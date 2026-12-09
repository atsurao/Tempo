import type { Item } from "../../Tempo/src/types";
import { planProposalWrite } from "../../Tempo/src/lib/manager/apply";
import { ManagerError } from "../../Tempo/src/lib/manager/errors";
import type { DispatchResult } from "../../Tempo/src/lib/manager/loop";
import { shouldAutoApply } from "../../Tempo/src/lib/manager/policy";
import { REVERSIBLE_KINDS, USER_DATA_KINDS } from "../../Tempo/src/lib/manager/run";
import type { ProposedAction } from "../../Tempo/src/lib/manager/tools";
import type { Proposal, RunTrigger, SourceKind } from "../../Tempo/src/lib/manager/types";
import { isQuietHours, type AgentConfig } from "./config";
import type { ManagerStore } from "./store";

/**
 * The one path from a model's proposed action to a row: validate the policy,
 * plan the write, then either queue or apply it. Headless runs and the email
 * poll share it, so the two can never disagree about what is allowed.
 */

export interface WriteContext {
  config: AgentConfig;
  store: ManagerStore;
  now: number;
  sourceKind: SourceKind;
  readOnly?: boolean;
  seen: Set<string>;
  proposals: Proposal[];
  /** Item id → updatedAt when the run's snapshot was read. */
  baseline?: Map<string, number>;
  /** The line the person typed, when the run came from quick add. */
  sourceExcerpt?: string;
  /** Re-checked before every write so a pause stops a run already in flight. */
  paused?: () => Promise<boolean>;
  /** Effective window state; defaults to the config flag for one-off writers. */
  learningMode?: boolean;
  /** The run trigger; morning and evening are internal reviews, not items. */
  runTrigger?: RunTrigger;
}

function overlaps(item: Item, start: number, end: number): boolean {
  if (item.deletedAt || item.start == null) return false;
  const itemEnd = item.end ?? item.start;
  return item.start < end && itemEnd > start;
}

function baseTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)$/i, "")
    .replace(/\s+\d+$/, "")
    .replace(/\s+/g, " ");
}

function titleKey(action: ProposedAction): string | null {
  if (action.kind !== "create_event" && action.kind !== "create_task") return null;
  const title = typeof action.payload.title === "string" ? action.payload.title : "";
  const normalized = baseTitle(title);
  return normalized ? `${action.kind}:title:${normalized}` : null;
}

/**
 * A single-item quick add may get two guessed times for the same title. Text
 * that names two times or two days is not that case: each one is a real item
 * and must survive. This is deliberately narrow.
 */
function namesSeveralItems(text: string | undefined): boolean {
  if (!text) return false;
  const times =
    text.match(
      /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gi,
    ) ?? [];
  if (times.length >= 2) return true;
  const days =
    text.match(/\b(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|rday|urday)?\b/gi) ?? [];
  return new Set(days.map((day) => day.slice(0, 3).toLowerCase())).size >= 2;
}

/** Minutes after local midnight for each explicit `9am` / `2:30 pm` in the text. */
function namedTimes(text: string | undefined): number[] {
  if (!text) return [];
  const times: number[] = [];
  const pattern = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/gi;
  for (const match of text.matchAll(pattern)) {
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    if (hour < 1 || hour > 12 || minute > 59) continue;
    if (match[3].toLowerCase().startsWith("p") && hour !== 12) hour += 12;
    if (match[3].toLowerCase().startsWith("a") && hour === 12) hour = 0;
    times.push(hour * 60 + minute);
  }
  return times;
}

function localMinutes(timestamp: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(new Date(timestamp));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function shiftedDay(now: number, days: number): string {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return dayKey(date.getTime());
}

/** Local days the text explicitly names, so a wrong day can be caught. */
function namedDays(text: string | undefined, now: number): Set<string> {
  const days = new Set<string>();
  if (!text) return days;
  const lower = text.toLowerCase();
  if (/\btoday\b/.test(lower)) days.add(shiftedDay(now, 0));
  if (/\btomorrow\b/.test(lower)) days.add(shiftedDay(now, 1));

  const today = new Date(now);
  for (let index = 0; index < WEEKDAYS.length; index += 1) {
    const name = WEEKDAYS[index];
    const short = name.slice(0, 3);
    if (!new RegExp(`\\b(?:${name}|${short})\\b`, "i").test(lower)) continue;
    let delta = (index - today.getDay() + 7) % 7;
    if (new RegExp(`\\bnext\\s+(?:${name}|${short})\\b`, "i").test(lower) && delta === 0) {
      delta = 7;
    }
    days.add(shiftedDay(now, delta));
  }

  const monthPattern = new RegExp(
    `\\b(${MONTHS.join("|")}|${MONTHS.map((month) => month.slice(0, 3)).join("|")})\\.?\\s+(\\d{1,2})\\b`,
    "i",
  );
  const match = lower.match(monthPattern);
  if (match) {
    const monthName = match[1].toLowerCase();
    const month = MONTHS.findIndex(
      (name) => name === monthName || name.slice(0, 3) === monthName,
    );
    const day = Number(match[2]);
    if (month >= 0 && day >= 1 && day <= 31) {
      const date = new Date(now);
      date.setMonth(month, day);
      date.setHours(0, 0, 0, 0);
      const startOfToday = new Date(now);
      startOfToday.setHours(0, 0, 0, 0);
      if (date.getTime() < startOfToday.getTime()) date.setFullYear(date.getFullYear() + 1);
      days.add(dayKey(date.getTime()));
    }
  }
  return days;
}

/** Two events at the same minute whose titles differ only by a suffix. */
function startKey(action: ProposedAction): string | null {
  if (action.kind !== "create_event") return null;
  const start = action.payload.start;
  const title = action.payload.title;
  if (typeof start !== "number" || typeof title !== "string") return null;
  const base = baseTitle(title);
  return base ? `create_event:start:${Math.floor(start / 60_000)}:${base}` : null;
}

const REVIEW_TITLE = /\bschedule\s+(?:reviews?|audits?)\b/;
const SWEEP_TITLE =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|evening|daily|weekly|nightly|today|tomorrow)\b(?:\s+\w+){0,3}\s+sweeps?\b/;

function titleWords(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A scheduled run must never add its own label to the calendar. */
function isRunTitle(action: ProposedAction, store: ManagerStore): boolean {
  if (
    action.kind !== "create_event" &&
    action.kind !== "create_task" &&
    action.kind !== "update_item"
  ) {
    return false;
  }
  const targetId = action.payload.targetId;
  const proposed = action.payload.title;
  const title =
    typeof proposed === "string" && proposed.trim()
      ? proposed
      : action.kind === "update_item" && typeof targetId === "string"
        ? store.getItem(targetId)?.title
        : proposed;
  if (typeof title !== "string") return false;
  const words = titleWords(title);
  return REVIEW_TITLE.test(words) || SWEEP_TITLE.test(words);
}

export function createWriter(context: WriteContext) {
  const { store, config, now } = context;

  return async (action: ProposedAction): Promise<DispatchResult> => {
    if (context.readOnly) throw new ManagerError("This run is read-only.");
    if (context.paused && (await context.paused())) {
      return {
        message: "Stopped: the manager was paused during this run.",
        applied: false,
        recorded: false,
        paused: true,
      };
    }
    const scheduledReview = context.runTrigger === "morning" || context.runTrigger === "evening";
    if (scheduledReview && isRunTitle(action, store)) {
      return {
        message:
          "Skipped: a scheduled review is not a calendar item. Do not add the morning or evening sweep itself; change only real work in the snapshot.",
        applied: false,
        recorded: false,
      };
    }
    const key = `${action.kind}:${JSON.stringify(action.payload)}`;
    if (context.seen.has(key)) {
      return {
        message: "Skipped a duplicate of a proposal already made in this run.",
        applied: false,
        recorded: false,
      };
    }
    if (
      context.sourceKind === "quick_add" &&
      action.kind === "create_event" &&
      typeof action.payload.start === "number"
    ) {
      const named = namedTimes(context.sourceExcerpt);
      // Two or more named times mean the text is a timed list. A time the text
      // did not name is usually the model converting a wall clock to UTC.
      if (named.length >= 2) {
        const start = localMinutes(action.payload.start);
        if (!named.some((time) => Math.abs(time - start) <= 1)) {
          return {
            message: `Skipped: the text names ${named.map(clock).join(", ")}, but this event starts at ${clock(start)}. Use one of the named times, not a UTC conversion.`,
            applied: false,
            recorded: false,
          };
        }
      }
      const days = namedDays(context.sourceExcerpt, context.now);
      if (days.size > 0 && !days.has(dayKey(action.payload.start))) {
        return {
          message:
            "Skipped: this event is not on a day the text names. Use the day the text names, not a nearby one.",
          applied: false,
          recorded: false,
        };
      }
    }

    const singleItemQuickAdd =
      context.sourceKind === "quick_add" && !namesSeveralItems(context.sourceExcerpt);
    const sameTitle = singleItemQuickAdd ? titleKey(action) : null;
    if (sameTitle && context.seen.has(sameTitle)) {
      return {
        message:
          "Skipped: this run already recorded a proposal with this title. Do not add another version; finish with the one already recorded.",
        applied: false,
        recorded: false,
      };
    }
    const sameStart = context.sourceKind === "quick_add" ? startKey(action) : null;
    if (sameStart && context.seen.has(sameStart)) {
      return {
        message:
          "Skipped: this run already recorded that event at this time. Record a different time the text names, or finish.",
        applied: false,
        recorded: false,
      };
    }
    context.seen.add(key);
    if (sameTitle) context.seen.add(sameTitle);
    if (sameStart) context.seen.add(sameStart);

    const targetId = action.payload.targetId;
    if (targetId && context.baseline?.has(targetId)) {
      const current = store.getItem(targetId);
      const seenAt = context.baseline.get(targetId);
      if (current && seenAt != null && current.updatedAt !== seenAt) {
        return {
          message:
            "Skipped: that item changed after this run read it. Nothing was overwritten; it can be proposed again on the next run.",
          applied: false,
          recorded: false,
        };
      }
    }

    const proposal = store.makeProposal({
      kind: action.kind,
      actionClass: action.actionClass,
      payload: action.payload,
      rationale: action.rationale,
      confidence: action.confidence,
      sourceKind: context.sourceKind,
      sourceRef: action.sourceRef ?? null,
      sourceExcerpt: action.sourceExcerpt ?? context.sourceExcerpt ?? null,
    });

    const trust = store.trustFor(action.actionClass);
    const conflicts =
      action.kind === "create_event" &&
      typeof action.payload.start === "number" &&
      typeof action.payload.end === "number" &&
      store
        .items()
        .some((item) =>
          overlaps(item, action.payload.start as number, action.payload.end as number),
        );

    const policyInput = {
      kind: action.kind,
      actionClass: action.actionClass,
      confidence: action.confidence,
      reversible: REVERSIBLE_KINDS[action.kind],
      touchesUserData: USER_DATA_KINDS[action.kind],
      conflicts,
      trustLevel: trust.level,
      allowlisted: action.actionClass.endsWith("_allowlisted"),
    };

    let verdict = shouldAutoApply(policyInput);
    if (verdict === "ask" && (context.learningMode ?? config.learningMode)) {
      const eligible = shouldAutoApply({ ...policyInput, trustLevel: "auto" });
      if (eligible === "auto") verdict = "auto";
    }

    // Quiet hours do not stop the run, but they stop silent additions dated
    // today. Anything planned for tomorrow or later can still apply.
    if (verdict === "auto" && config.quietHours) {
      const startOfTomorrow = new Date(now);
      startOfTomorrow.setHours(24, 0, 0, 0);
      const targetTime = action.payload.start ?? action.payload.dueAt ?? null;
      const quiet = isQuietHours(now, config.quietHours);
      if (
        quiet &&
        (action.kind === "create_event" || action.kind === "create_task") &&
        (targetTime == null || targetTime < startOfTomorrow.getTime())
      ) {
        verdict = "ask";
      }
    }

    if (verdict === "auto" && (action.kind === "label_email" || action.kind === "archive_email")) {
      const queued = store.recordEmailAuto(proposal);
      context.proposals.push(queued);
      return {
        message: `Recorded "${queued.rationale}" (${queued.id}); the next mail poll will carry it out.`,
        applied: true,
        proposalId: queued.id,
        recorded: true,
      };
    }

    if (verdict === "auto") {
      const plan = planProposalWrite(proposal, proposal.payload, {
        existing: proposal.payload.targetId ? store.getItem(proposal.payload.targetId) : null,
        now,
      });
      const applied = store.applyProposal(proposal, plan, "auto_applied");
      context.proposals.push(applied);
      return {
        message: `Applied "${applied.rationale}" (${applied.id}). It can be undone.`,
        applied: true,
        proposalId: applied.id,
        recorded: true,
      };
    }

    store.queueProposal(proposal);
    context.proposals.push(proposal);
    return {
      message:
        verdict === "never"
          ? `Recorded "${proposal.rationale}" (${proposal.id}) but this class never applies itself; it is waiting for the user.`
          : `Recorded "${proposal.rationale}" (${proposal.id}); it will ask first.`,
      applied: false,
      proposalId: proposal.id,
      recorded: true,
    };
  };
}
