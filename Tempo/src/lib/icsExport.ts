import type { Item, Project } from "../types";

/**
 * Build an iCalendar file from the workspace's events.
 *
 * Tempo keeps all-day ends inclusive and stores recurring exceptions as child
 * rows. An export has to put both back into RFC 5545 shape: an exclusive
 * all-day DTEND, one master VEVENT with RRULE, EXDATE for cancelled
 * occurrences, and RECURRENCE-ID rows for moved ones. Timed events are written
 * in UTC, so the file means the same instant on another device.
 */

export interface IcsExportOptions {
  /** Restrict the file to one calendar. Undefined or null means every event. */
  projectId?: string | null;
  /** Fixed clock, mainly so tests can assert DTSTAMP and the file name. */
  now?: number;
}

export interface IcsExportResult {
  text: string;
  /** Number of VEVENT components, not occurrences of a recurring series. */
  count: number;
  fileName: string;
  calendarName: string;
}

const CRLF = "\r\n";
const MAX_OCTETS = 75;
const HOUR_MS = 60 * 60 * 1000;

const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** RFC 5545 UTC timestamp: 20260115T140000Z. */
function utcStamp(value: number): string {
  const date = new Date(value);
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

/** Calendar date in the reader's zone, used for all-day values. */
function dateStamp(value: number): string {
  const date = new Date(value);
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function nextDateStamp(value: number): string {
  const date = new Date(value);
  return dateStamp(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime());
}

/** RFC 5545 TEXT escaping. Newlines become the literal \n sequence. */
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/**
 * Fold a content line so no physical line is longer than 75 octets. A
 * continuation starts with one space, as RFC 5545 requires. This counts UTF-8
 * bytes, not characters, because an emoji is four octets.
 */
function foldLine(line: string): string {
  if (!encoder) return line;

  const chunks: string[] = [];
  let current = "";
  let octets = 0;

  for (const character of line) {
    const size = encoder.encode(character).length;
    const limit = chunks.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
    if (octets + size > limit) {
      chunks.push(current);
      current = "";
      octets = 0;
    }
    current += character;
    octets += size;
  }
  chunks.push(current);

  return chunks.map((chunk, index) => (index === 0 ? chunk : ` ${chunk}`)).join(CRLF);
}

function textLine(name: string, value: string): string {
  return `${name}:${escapeText(value)}`;
}

function dateLine(
  name: "DTSTART" | "DTEND" | "RECURRENCE-ID",
  value: number,
  allDay: boolean,
): string {
  return `${name}${allDay ? ";VALUE=DATE" : ""}:${allDay ? dateStamp(value) : utcStamp(value)}`;
}

function exDateLine(values: number[], allDay: boolean): string {
  const dates = [...new Set(values)].sort((a, b) => a - b);
  const encoded = dates.map((value) => (allDay ? dateStamp(value) : utcStamp(value)));
  return `EXDATE${allDay ? ";VALUE=DATE" : ""}:${encoded.join(",")}`;
}

/** Keep only the rule body. Tempo stores it without the `RRULE:` prefix. */
function ruleBody(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/^RRULE:/i, "")
    .replace(/[\r\n]+/g, "")
    .trim();
}

function eventUid(item: Item): string {
  const source = item.sourceUid?.replace(/[\r\n]+/g, "").trim();
  return source || `tempo-${item.id}@tempo.local`;
}

/** The events an export would consider, before cancelled rows are dropped. */
export function exportableEvents(items: Item[], projectId?: string | null): Item[] {
  return items.filter(
    (item) =>
      item.type === "event" &&
      !item.deletedAt &&
      item.start != null &&
      (projectId == null || item.projectId === projectId),
  );
}

/** The start and end to write. All-day end stays exclusive in the output. */
function eventRange(item: Item): { start: number; end: number; allDay: boolean } | null {
  if (item.start == null) return null;
  const allDay = Boolean(item.allDay);
  const start = item.start;
  let end = item.end != null && item.end > start ? item.end : start + HOUR_MS;
  if (allDay) {
    end = item.end != null && item.end >= start ? item.end : start;
  }
  return { start, end, allDay };
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function fileDate(value: number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function componentLines(
  item: Item,
  uid: string,
  range: { start: number; end: number; allDay: boolean },
  now: number,
  extra: string[] = [],
): string[] {
  const lines = [
    "BEGIN:VEVENT",
    textLine("UID", uid),
    `DTSTAMP:${utcStamp(now)}`,
    dateLine("DTSTART", range.start, range.allDay),
    // DTEND is exclusive for all-day events, so the day after the stored
    // inclusive end.
    range.allDay
      ? `DTEND;VALUE=DATE:${nextDateStamp(range.end)}`
      : dateLine("DTEND", range.end, false),
  ];

  lines.push(textLine("SUMMARY", item.title.trim() || "Untitled event"));
  if (item.body?.trim()) lines.push(textLine("DESCRIPTION", item.body.trim()));
  if (item.location?.trim()) lines.push(textLine("LOCATION", item.location.trim()));
  // URL is a URI value, not TEXT: a comma or semicolon in it must stay as it
  // is. Strip line breaks only so one property cannot become two lines.
  if (item.url?.trim()) lines.push(`URL:${item.url.trim().replace(/[\r\n]+/g, "")}`);
  if (Number.isFinite(item.updatedAt)) lines.push(`LAST-MODIFIED:${utcStamp(item.updatedAt)}`);
  lines.push(...extra);
  lines.push("END:VEVENT");
  return lines;
}

export function buildIcsExport(
  items: Item[],
  projects: Project[],
  options: IcsExportOptions = {},
): IcsExportResult {
  const now = options.now ?? Date.now();
  const projectId = options.projectId || null;
  const project = projectId ? projects.find((entry) => entry.id === projectId) : undefined;
  const calendarName = project?.name.trim() || "Tempo";

  const scoped = exportableEvents(items, projectId);
  const byId = new Map(scoped.map((item) => [item.id, item]));

  // A cancelled exception becomes EXDATE on its master. It must not become a
  // visible VEVENT.
  const exdates = new Map<string, number[]>();
  for (const item of scoped) {
    if (!item.cancelled || item.originalStart == null) continue;
    const parent = item.recurrenceParentId ? byId.get(item.recurrenceParentId) : undefined;
    if (!parent) continue;
    const values = exdates.get(parent.id) ?? [];
    values.push(item.originalStart);
    exdates.set(parent.id, values);
  }

  const blocks: { start: number; text: string }[] = [];

  for (const item of scoped) {
    if (item.cancelled) continue;
    const range = eventRange(item);
    if (!range) continue;

    const parent = item.recurrenceParentId ? byId.get(item.recurrenceParentId) : undefined;
    if (parent) {
      // A moved occurrence points at the master's UID and its old start, then
      // carries its new dates. It never repeats.
      if (item.originalStart == null) continue;
      const lines = componentLines(item, eventUid(parent), range, now, [
        dateLine("RECURRENCE-ID", item.originalStart, range.allDay),
      ]);
      blocks.push({ start: range.start, text: lines.map(foldLine).join(CRLF) });
      continue;
    }

    const extra: string[] = [];
    const rule = ruleBody(item.recurrence?.rrule);
    if (rule) extra.push(`RRULE:${rule}`);
    const excluded = exdates.get(item.id);
    if (excluded?.length) extra.push(exDateLine(excluded, range.allDay));

    const lines = componentLines(item, eventUid(item), range, now, extra);
    blocks.push({ start: range.start, text: lines.map(foldLine).join(CRLF) });
  }

  blocks.sort((a, b) => a.start - b.start || a.text.localeCompare(b.text));

  const head = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Tempo//Tempo//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    textLine("X-WR-CALNAME", calendarName),
  ].map(foldLine);

  const text = [...head, ...blocks.map((block) => block.text), "END:VCALENDAR"].join(CRLF) + CRLF;
  const base = calendarName.trim().toLowerCase() === "tempo"
    ? "tempo-calendar"
    : `tempo-${slug(calendarName) || "calendar"}`;

  return {
    text,
    count: blocks.length,
    fileName: `${base}-${fileDate(now)}.ics`,
    calendarName,
  };
}
