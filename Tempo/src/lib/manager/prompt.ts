import type { Item } from "../../types";
import type { Preference } from "./types";

/**
 * Prompts are built here so the app, the agent and the tests all describe the
 * same rules in the same order. "Now" is always injected: the model is never
 * asked to know today's date or the reader's timezone.
 */

export const HARD_RULES = [
  "You are Tempo's schedule manager. You act on the user's own calendar and tasks.",
  "Never invent an item id. Only use ids that appear in the snapshot or in a tool result.",
  "Every date and time you emit is an absolute millisecond timestamp. Compute it from the NOW line; never assume your own clock.",
  "Writes are proposals, not promises: record the smallest correct change and let the policy decide. The user can edit or undo them.",
  "Every write call includes a rationale: one short sentence explaining why this action follows from the request or evidence. Do not include hidden reasoning steps or restate the title.",
  "Never claim something was applied. The tool result says what happened.",
  "Act on the best reading of the request. When a start time, end time, duration or exact day is missing or vague, choose the most reasonable option from the snapshot, findFreeSlots and the known preferences, record it, and name the assumption in your summary. A proposal the user can edit beats a question.",
  "Defaults when the text is silent: an event lasts 60 minutes; a named day without a time starts at the first free hour between 09:00 and 17:00; no named day means the earliest such slot in the next seven days; a task with an implied due date is due at 17:00 that day. A pattern in the snapshot or a known preference overrides a default.",
  "A request to spend time is an event: schedule, book, block, meet, class, study session, appointment, lunch, flight. Give it a default slot and call createEvent. A request to get a piece of work done is a task: finish, submit, review, buy, write, send, fix, call. Call createTask and leave dueAt off unless a deadline is stated.",
  "A scheduled review is not a calendar item. Never create or rename an event or task for the run itself; change only real work in the snapshot.",
  "Record every item and every time the text explicitly names, once each. Never record alternate times or a second version of one item.",
  "Ask only when a guess would move, delete or send something the user made and no sensible option exists. Ask at most one question per request. A question ends the run; the answer starts a new run that must finish without asking again.",
  "Do not delete a series, send email, or modify events in the past. Those are never automatic.",
  "Source text beats preference: an explicit time in a confirmation is not moved to fit a habit.",
  "Only pass createEvent.recurrence when the text names a repeat; use an RFC 5545 RRULE body and never infer a rule from a single date.",
  "Finish with the finish tool and one short line. No markdown, no follow-up questions in the summary.",
].join("\n");

function iso(timestamp: number | null | undefined): string | null {
  if (timestamp == null) return null;
  return new Date(timestamp).toISOString();
}

function compact(item: Item): Record<string, unknown> {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    start: iso(item.start),
    end: iso(item.end),
    dueAt: iso(item.dueAt),
    allDay: item.allDay ?? false,
    status: item.status ?? null,
    priority: item.priority ?? null,
    location: item.location ?? null,
    projectId: item.projectId ?? null,
    parentId: item.parentId ?? null,
    recurrence: item.recurrence?.rrule ?? null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The model is told the clock twice on purpose: in the system prompt and in
 * the goal. Without the second one, gpt-oss has answered with dates from its
 * training data, so the user message carries an explicit local calendar line.
 */
export function calendarAnchor(now: number, timezone?: string): string {
  const zone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "local time";
  let local: string;
  try {
    local = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: zone,
      timeZoneName: "short",
    }).format(now);
  } catch {
    local = new Date(now).toISOString();
  }
  const nine = new Date(now);
  nine.setHours(9, 0, 0, 0);
  return `CALENDAR: ${local}. NOW_MS: ${now}. Every time you emit is epoch ms for ${zone} wall-clock time: 09:00 means 09:00 ${zone}, not 09:00 UTC. A 09:00 ${zone} slot on this local day starts at ${nine.getTime()} (${nine.toISOString()}). Compute it from this line, never from memory.`;
}

/**
 * A compact view of the week around now, plus every open task with no date.
 * The dataset is small, so this is cheaper and more reliable than retrieval.
 */
export function buildSnapshot(items: Item[], now: number, days = 7): string {
  const from = now - days * DAY_MS;
  const to = now + days * DAY_MS;
  const live = items.filter((item) => !item.deletedAt);
  const near = live.filter((item) => {
    if (item.start != null) return item.start >= from && item.start <= to;
    if (item.dueAt != null) return item.dueAt >= from && item.dueAt <= to;
    return false;
  });
  const undatedTasks = live.filter(
    (item) => item.type === "task" && item.start == null && item.dueAt == null && item.status !== "done",
  );

  const rows = [...near, ...undatedTasks].sort(
    (a, b) => (a.start ?? a.dueAt ?? Number.MAX_SAFE_INTEGER) - (b.start ?? b.dueAt ?? Number.MAX_SAFE_INTEGER),
  );
  return JSON.stringify(
    {
      range: { from: iso(from), to: iso(to) },
      items: rows.slice(0, 200).map(compact),
    },
    null,
    2,
  );
}

export function preferencesBlock(preferences: Preference[]): string {
  const active = preferences.filter((preference) => preference.status === "active");
  if (active.length === 0) return "KNOWN PREFERENCES: none yet.";
  return [
    "KNOWN PREFERENCES (apply unless the source text contradicts):",
    ...active.map((preference) => `- ${preference.statement} (evidence: ${preference.evidenceCount})`),
  ].join("\n");
}

export interface SystemPromptOptions {
  now: number;
  timezone?: string;
  preferences?: Preference[];
  /** False once the person has answered one clarification for this request. */
  allowQuestions?: boolean;
}

export function buildSystemPrompt(options: SystemPromptOptions): string {
  const timezone =
    options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "local time";
  const lines = [
    HARD_RULES,
    "",
    `NOW: ${new Date(options.now).toISOString()} (${timezone})`,
    "",
    preferencesBlock(options.preferences ?? []),
  ];
  if (options.allowQuestions === false) {
    lines.push(
      "",
      "This request already has its one clarification. Do not call askUser: choose the best option from the snapshot, record it, and say what you assumed.",
    );
  }
  return lines.join("\n");
}

export interface RunPromptOptions {
  goal: string;
  items: Item[];
  now: number;
  extra?: string;
  timezone?: string;
}

export function buildRunMessage(options: RunPromptOptions): string {
  const lines = [
    `GOAL: ${options.goal}`,
    "",
    calendarAnchor(options.now, options.timezone),
    "",
    "SNAPSHOT (all times ISO; ids are real):",
    buildSnapshot(options.items, options.now),
  ];
  if (options.extra?.trim()) {
    lines.push("", "CONTEXT:", options.extra.trim());
  }
  return lines.join("\n");
}

/**
 * A question ends its run, so the answer has to start the next one. This goal
 * carries the original request and the answer into that run; without it the
 * manager would record the answer and stop there.
 */
export interface AnswerMessageOptions {
  question: string;
  answer: string;
  /** The line the person originally typed, when the run recorded one. */
  original?: string | null;
}

export function buildAnswerMessage(options: AnswerMessageOptions): string {
  const lines = ["The user has answered a question you asked earlier."];
  if (options.original?.trim()) {
    lines.push(`ORIGINAL REQUEST: ${options.original.trim()}`);
  }
  lines.push(
    `QUESTION: ${options.question}`,
    `ANSWER: ${options.answer}`,
    "The user has already answered once. Do not ask another question: choose the best option from the calendar and this answer, record it, and name any assumption in the summary.",
  );
  return lines.join("\n");
}

/** The answer style the Ask surface relies on: short, and citing real rows. */
export function buildAskMessage(
  question: string,
  items: Item[],
  now: number,
  timezone?: string,
): string {
  return [
    `QUESTION: ${question}`,
    "",
    "Answer in at most four short lines. Name the items the answer is built from.",
    "Call finish with those item ids in itemIds so the reader can tap through.",
    "This run is read-only: you cannot change anything, and you must not pretend to.",
    "",
    calendarAnchor(now, timezone),
    "",
    "SNAPSHOT (all times ISO; ids are real):",
    buildSnapshot(items, now),
  ].join("\n");
}
