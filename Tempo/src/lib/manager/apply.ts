import type { Item } from "../../types";
import { uid } from "../id";
import { ManagerPlanError } from "./errors";
import type {
  Preference,
  PreferenceDomain,
  Proposal,
  ProposalPayload,
  ProposalKind,
  UndoPayload,
} from "./types";

/**
 * The item math behind every applied proposal, with no database in sight.
 *
 * The app runs it inside its Dexie transaction; the agent runs it against its
 * journal replica. One implementation means an edit made on the Mac and one
 * made by the headless run produce the same rows.
 */

export type PlannedTable = "items" | "preferences";

export interface PlannedRow {
  table: PlannedTable;
  row: Record<string, unknown> & { id: string };
}

export interface PlannedWrite {
  /** The state the proposal actually produced, after any user edits. */
  applied: ProposalPayload;
  undoPayload: UndoPayload;
  rows: PlannedRow[];
}

export interface PlanContext {
  /** The target item, for update/complete/delete. Null otherwise. */
  existing: Item | null;
  now: number;
  /** Injected so tests can pin ids; defaults to the app's uid(). */
  newId?: (prefix: string) => string;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function minutesOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  return date.getHours() * 60 + date.getMinutes();
}

function clockLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h < 12 ? "AM" : "PM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour} ${suffix}` : `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function planProposalWrite(
  proposal: Pick<Proposal, "kind" | "id">,
  payload: ProposalPayload,
  ctx: PlanContext,
): PlannedWrite {
  const newId = ctx.newId ?? uid;
  const { targetId, question, options, ...fields } = payload;

  if (proposal.kind === "question") {
    return {
      applied: { question, options, answer: payload.answer },
      undoPayload: { created: [], previous: [] },
      rows: [],
    };
  }

  if (proposal.kind === "add_preference") {
    const statement = payload.statement?.trim() || payload.title?.trim();
    if (!statement) throw new ManagerPlanError("That preference has no statement.");
    const preference: Preference = {
      id: newId("pref"),
      domain: (payload.preferenceDomain ?? "other") as PreferenceDomain,
      statement,
      evidenceCount: 1,
      evidenceProposalIds: [proposal.id],
      status: "active",
      origin: "user",
      createdAt: ctx.now,
    };
    return {
      applied: { statement, preferenceDomain: preference.domain },
      undoPayload: { created: [], previous: [], preferences: [preference.id] },
      rows: [
        { table: "preferences", row: preference as unknown as Record<string, unknown> & { id: string } },
      ],
    };
  }

  // Mailbox proposals name a message, not an item, and only the agent holds the
  // IMAP connection. Failing here keeps them from being treated as item edits.
  if (proposal.kind === "label_email" || proposal.kind === "archive_email") {
    throw new ManagerPlanError(`"${proposal.kind}" is handled by the email path, not this one.`);
  }

  const kind: ProposalKind = proposal.kind;
  if (kind === "create_event" || kind === "create_task") {
    const type: Item["type"] = kind === "create_task" ? "task" : "event";
    const item: Item = {
      ...(fields as Partial<Item>),
      id: newId("i"),
      type,
      title: fields.title?.trim() ? fields.title : "Untitled",
      createdAt: ctx.now,
      updatedAt: ctx.now,
      tagIds: fields.tagIds ?? [],
      reminders: fields.reminders ?? [],
      order: fields.order ?? ctx.now % 1_000_000,
    };
    if (type === "task") {
      item.status = item.status ?? "todo";
      item.priority = item.priority ?? 0;
    }
    return {
      applied: item as ProposalPayload,
      undoPayload: { created: [item.id], previous: [] },
      rows: [{ table: "items", row: item as unknown as Record<string, unknown> & { id: string } }],
    };
  }

  // Everything else names the row it is about.
  if (!targetId) throw new ManagerPlanError("That proposal does not say which item it is about.");
  const existing = ctx.existing;
  if (!existing || existing.id !== targetId) {
    throw new ManagerPlanError("That item is no longer here.");
  }

  if (kind === "update_item") {
    const patch: Partial<Item> = { ...(fields as Partial<Item>), updatedAt: ctx.now };
    const next = { ...existing, ...patch };
    // A move may name only one endpoint. Keep the original span instead of
    // silently collapsing the event to zero minutes.
    if (existing.start != null && existing.end != null) {
      const duration = existing.end - existing.start;
      if (patch.start != null && patch.end == null) next.end = patch.start + duration;
      if (patch.end != null && patch.start == null) next.start = patch.end - duration;
    }
    if (next.start != null && next.end != null && next.end <= next.start) {
      throw new ManagerPlanError("That change would make an item end before it starts.");
    }
    return {
      applied: fields,
      undoPayload: { created: [], previous: [existing] },
      rows: [{ table: "items", row: next as unknown as Record<string, unknown> & { id: string } }],
    };
  }

  if (kind === "complete_task") {
    const patch: Partial<Item> = {
      status: "done",
      completedAt: ctx.now,
      progressPct: 100,
      updatedAt: ctx.now,
    };
    return {
      applied: patch as ProposalPayload,
      undoPayload: { created: [], previous: [existing] },
      rows: [
        {
          table: "items",
          row: { ...existing, ...patch } as unknown as Record<string, unknown> & { id: string },
        },
      ],
    };
  }

  if (kind === "delete_item") {
    const patch: Partial<Item> = { deletedAt: ctx.now, updatedAt: ctx.now };
    return {
      applied: patch as ProposalPayload,
      undoPayload: { created: [], previous: [existing] },
      rows: [
        {
          table: "items",
          row: { ...existing, ...patch } as unknown as Record<string, unknown> & { id: string },
        },
      ],
    };
  }

  throw new ManagerPlanError(`"${kind}" has no write path.`);
}

/**
 * What a human edit changed, in scheduling terms. Only fields the intent
 * actually set are compared, so an accept that just fills in defaults teaches
 * nothing.
 */
export interface LearnedDelta {
  key: string;
  domain: PreferenceDomain;
  field: "duration" | "time_of_day" | "title" | "type" | "due" | "other";
  from: string | number;
  to: string | number;
  statement: string;
}

function durationOf(payload: ProposalPayload): number | null {
  if (payload.start == null || payload.end == null) return null;
  return Math.round((payload.end - payload.start) / 60_000);
}

export function extractDeltas(intent: ProposalPayload, applied: ProposalPayload): LearnedDelta[] {
  const deltas: LearnedDelta[] = [];

  const beforeDuration = durationOf(intent);
  const afterDuration = durationOf(applied);
  if (beforeDuration != null && afterDuration != null && beforeDuration !== afterDuration) {
    deltas.push({
      key: `duration_min:${afterDuration}`,
      domain: "duration",
      field: "duration",
      from: beforeDuration,
      to: afterDuration,
      statement: `default new events to ${afterDuration} minutes`,
    });
  }

  if (intent.start != null && applied.start != null && intent.start !== applied.start) {
    const before = minutesOfDay(intent.start);
    const after = minutesOfDay(applied.start);
    if (before !== after) {
      const day = DAY_NAMES[new Date(applied.start).getDay()];
      deltas.push({
        key: `start_minute:${after}`,
        domain: "time_of_day",
        field: "time_of_day",
        from: before,
        to: after,
        statement: `start new items around ${clockLabel(after)} (seen on a ${day})`,
      });
    }
  }

  if (intent.type && applied.type && intent.type !== applied.type) {
    deltas.push({
      key: `type:${applied.type}`,
      domain: "scheduling",
      field: "type",
      from: intent.type,
      to: applied.type,
      statement: `prefer ${applied.type}s for this kind of note`,
    });
  }

  return deltas;
}
