import type { Item } from "../../types";
import type { ProposalKind, ProposalPayload } from "./types";

/**
 * The only surface the model gets. Reads run against whatever store the caller
 * supplies — Dexie in the app, the journal replica in the headless agent —
 * and writes do not write. They return an intent, which the runtime records as
 * a proposal and the policy decides about. A read-only tool set simply does not
 * contain the write tools, so "the ask surface cannot change anything" is a
 * property of the registry rather than a sentence in a prompt.
 */

export type ToolName =
  | "getItems"
  | "findFreeSlots"
  | "summarize"
  | "finish"
  | "createEvent"
  | "createTask"
  | "updateItem"
  | "completeTask"
  | "askUser"
  | "addPreference";

export interface ToolDefinition {
  name: ToolName;
  kind: "read" | "write";
  description: string;
}

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { name: "getItems", kind: "read", description: "Items overlapping a date range." },
  { name: "findFreeSlots", kind: "read", description: "Free stretches long enough for a block." },
  { name: "summarize", kind: "read", description: "Counts by type and status for a range." },
  { name: "finish", kind: "read", description: "End the run with one summary line." },
  { name: "createEvent", kind: "write", description: "Propose a new event." },
  { name: "createTask", kind: "write", description: "Propose a new task, with or without a due date." },
  { name: "updateItem", kind: "write", description: "Propose a change to an existing item." },
  { name: "completeTask", kind: "write", description: "Propose completing a task." },
  { name: "askUser", kind: "write", description: "Put a question in the review queue." },
  { name: "addPreference", kind: "write", description: "Propose a standing preference." },
];

export const READ_TOOL_NAMES: readonly ToolName[] = TOOL_DEFINITIONS.filter(
  (tool) => tool.kind === "read",
).map((tool) => tool.name);

export const WRITE_TOOL_NAMES: readonly ToolName[] = TOOL_DEFINITIONS.filter(
  (tool) => tool.kind === "write",
).map((tool) => tool.name);

/** What a write tool returns instead of writing. */
export interface ProposedAction {
  kind: ProposalKind;
  actionClass: string;
  payload: ProposalPayload;
  rationale: string;
  confidence: number;
  /** The email message this came from, when the evidence was mail. */
  sourceRef?: string | null;
  /** The original snippet, shown with the proposal. */
  sourceExcerpt?: string | null;
}

export class ManagerToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagerToolError";
  }
}

/** The store the read tools see. Swapped per runtime, never imported. */
export type ItemSource = () => Promise<Item[]>;

export interface ManagerTools {
  readonly readOnly: boolean;
  names(): ToolName[];
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

const DAY_START_HOUR = 8;
const DAY_END_HOUR = 20;
const STEP_MIN = 15;
const MAX_ROWS = 200;
const MAX_SLOTS = 5;

function endOf(item: Item): number | null {
  if (item.end != null) return item.end;
  if (item.start != null) return item.start;
  return null;
}

function overlapsRange(item: Item, from: number, to: number): boolean {
  if (item.start != null) {
    const end = endOf(item) ?? item.start;
    return item.start < to && end > from;
  }
  if (item.dueAt != null) return item.dueAt >= from && item.dueAt <= to;
  return false;
}

function compact(item: Item): Record<string, unknown> {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    start: item.start ?? null,
    end: item.end ?? null,
    dueAt: item.dueAt ?? null,
    status: item.status ?? null,
    allDay: item.allDay ?? false,
  };
}

function asNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ManagerToolError(`${name} needs a timestamp.`);
  }
  return value;
}

function asMinute(value: unknown, name: string): number {
  return Math.floor(asNumber(value, name) / 60_000) * 60_000;
}

function asText(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ManagerToolError(`${name} needs a non-empty string.`);
  }
  return value;
}

/** The model's one-line why, with a plain fallback for older or terse calls. */
function rationaleOf(args: Record<string, unknown>, fallback: string): string {
  const value = args.rationale;
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export interface ManagerToolsOptions {
  /** Every read runs against this. Required: no hidden global store. */
  items: ItemSource;
  readOnly?: boolean;
  /** Injected so a test can pin "now" instead of racing the clock. */
  now?: () => number;
}

export function createTools(options: ManagerToolsOptions): ManagerTools {
  const readOnly = options.readOnly ?? false;
  const now = options.now ?? (() => Date.now());

  const handlers: Record<ToolName, (args: Record<string, unknown>) => Promise<unknown>> = {
    async getItems(args) {
      const from = asNumber(args.from, "from");
      const to = asNumber(args.to, "to");
      const rows = await options.items();
      return rows
        .filter((item) => !item.deletedAt && overlapsRange(item, from, to))
        .sort((a, b) => (a.start ?? a.dueAt ?? 0) - (b.start ?? b.dueAt ?? 0))
        .slice(0, MAX_ROWS)
        .map(compact);
    },

    async findFreeSlots(args) {
      const from = asNumber(args.from, "from");
      const to = asNumber(args.to, "to");
      const durationMin =
        typeof args.durationMin === "number" && args.durationMin > 0 ? args.durationMin : 60;
      const duration = durationMin * 60_000;
      const notBefore = Math.max(from, now());

      const rows = await options.items();
      const busy = rows
        .filter((item) => !item.deletedAt && item.start != null)
        .map((item) => [item.start as number, endOf(item) ?? (item.start as number)] as const)
        .sort((a, b) => a[0] - b[0]);

      const slots: Array<{ start: number; end: number }> = [];
      const day = new Date(notBefore);
      day.setHours(0, 0, 0, 0);

      while (day.getTime() <= to && slots.length < MAX_SLOTS) {
        const open = day.getTime() + DAY_START_HOUR * 3_600_000;
        const close = day.getTime() + DAY_END_HOUR * 3_600_000;
        for (let start = open; start + duration <= close; start += STEP_MIN * 60_000) {
          const end = start + duration;
          if (start < notBefore || end > to) continue;
          const taken = busy.some(([busyStart, busyEnd]) => start < busyEnd && end > busyStart);
          if (taken) continue;
          slots.push({ start, end });
          if (slots.length >= MAX_SLOTS) break;
        }
        day.setDate(day.getDate() + 1);
      }
      return slots;
    },

    async summarize(args) {
      const from = asNumber(args.from, "from");
      const to = asNumber(args.to, "to");
      const rows = (await options.items()).filter(
        (item) => !item.deletedAt && overlapsRange(item, from, to),
      );
      const counts = { event: 0, task: 0, note: 0, done: 0, open: 0 };
      for (const item of rows) {
        counts[item.type] += 1;
        if (item.type === "task") {
          if (item.status === "done") counts.done += 1;
          else counts.open += 1;
        }
      }
      return { total: rows.length, ...counts };
    },

    async finish(args) {
      const itemIds = Array.isArray(args.itemIds)
        ? args.itemIds.filter((id): id is string => typeof id === "string").slice(0, 20)
        : [];
      return {
        summary: typeof args.summary === "string" ? args.summary : "",
        itemIds,
      };
    },

    async createEvent(args) {
      const start = asMinute(args.start, "start");
      const end = asMinute(args.end, "end");
      if (end <= start) throw new ManagerToolError("An event has to end after it starts.");
      const recurrence =
        typeof args.recurrence === "object" &&
        args.recurrence !== null &&
        typeof (args.recurrence as { rrule?: unknown }).rrule === "string" &&
        (args.recurrence as { rrule: string }).rrule.trim()
          ? { rrule: (args.recurrence as { rrule: string }).rrule.trim() }
          : null;
      const payload: ProposalPayload = {
        title: asText(args.title, "title"),
        start,
        end,
        allDay: args.allDay === true,
        location: typeof args.location === "string" ? args.location : undefined,
        recurrence,
      };
      return {
        kind: "create_event",
        // Recurrence is proposed, never created silently. The policy's never
        // list keeps this class on Ask even after trust has been earned.
        actionClass: recurrence ? "create_event_recurring" : "create_event_manual",
        payload,
        rationale: rationaleOf(args, "Added from a direct request."),
        confidence: 1,
      } satisfies ProposedAction;
    },

    async createTask(args) {
      const payload: ProposalPayload = { title: asText(args.title, "title") };
      if (typeof args.dueAt === "number" && Number.isFinite(args.dueAt)) {
        payload.dueAt = Math.floor(args.dueAt / 60_000) * 60_000;
      }
      if (typeof args.dueAllDay === "boolean") payload.dueAllDay = args.dueAllDay;
      if (typeof args.start === "number" && Number.isFinite(args.start)) {
        payload.start = Math.floor(args.start / 60_000) * 60_000;
      }
      if (typeof args.location === "string" && args.location.trim()) {
        payload.location = args.location.trim();
      }
      return {
        kind: "create_task",
        actionClass: "create_task_manual",
        payload,
        rationale: rationaleOf(args, "Added from a direct request."),
        confidence: 1,
      } satisfies ProposedAction;
    },

    async updateItem(args) {
      const targetId = asText(args.targetId, "targetId");
      const patch = args.patch;
      if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
        throw new ManagerToolError("updateItem needs a patch object.");
      }
      return {
        kind: "update_item",
        actionClass: "update_item_manual",
        payload: { targetId, ...(patch as ProposalPayload) },
        rationale: rationaleOf(args, "Edited an existing item."),
        confidence: 1,
      } satisfies ProposedAction;
    },

    async completeTask(args) {
      const targetId = asText(args.targetId, "targetId");
      return {
        kind: "complete_task",
        actionClass: "complete_task_manual",
        payload: { targetId },
        rationale: rationaleOf(args, "Marked the task done."),
        confidence: 1,
      } satisfies ProposedAction;
    },

    async askUser(args) {
      const question = asText(args.question, "question");
      const options = Array.isArray(args.options)
        ? args.options.filter((option): option is string => typeof option === "string")
        : [];
      return {
        kind: "question",
        actionClass: "ask_user",
        payload: { title: question, question, options },
        rationale: rationaleOf(args, "Needs an answer to continue."),
        confidence: 1,
      } satisfies ProposedAction;
    },

    async addPreference(args) {
      const statement = asText(args.statement, "statement");
      const domain =
        typeof args.domain === "string" &&
        ["duration", "time_of_day", "scheduling", "email", "other"].includes(args.domain)
          ? (args.domain as ProposalPayload["preferenceDomain"])
          : "other";
      return {
        kind: "add_preference",
        actionClass: "add_preference",
        payload: { statement, preferenceDomain: domain },
        rationale: rationaleOf(args, "Remembered as a standing preference."),
        confidence: 1,
      } satisfies ProposedAction;
    },
  };

  const available = TOOL_DEFINITIONS.filter((tool) => !readOnly || tool.kind === "read").map(
    (tool) => tool.name,
  );

  return {
    readOnly,
    names: () => [...available],
    async call(name, args = {}) {
      const definition = TOOL_DEFINITIONS.find((tool) => tool.name === name);
      if (!definition) throw new ManagerToolError(`There is no tool called "${name}".`);
      if (readOnly && definition.kind === "write") {
        throw new ManagerToolError(`"${name}" is not available to a read-only run.`);
      }
      return await handlers[definition.name](args);
    },
  };
}

export function isProposedAction(value: unknown): value is ProposedAction {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ProposedAction).kind === "string" &&
    typeof (value as ProposedAction).payload === "object"
  );
}
