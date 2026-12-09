import { describe, expect, it } from "vitest";
import type { Item, Project } from "../types";
import { parseIcs } from "./ics";
import { buildIcsExport } from "./icsExport";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const BIOLOGY: Project = {
  id: "p1",
  name: "Biology 101",
  color: "#4f9d8a",
  order: 0,
};

const HISTORY: Project = {
  id: "p2",
  name: "History",
  color: "#c9863f",
  order: 1,
};

function event(overrides: Partial<Item> = {}): Item {
  const start = overrides.start ?? Date.UTC(2026, 0, 15, 14, 0, 0);
  return {
    id: "e1",
    type: "event",
    title: "Lecture",
    body: undefined,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    projectId: null,
    start,
    end: overrides.end ?? start + 60 * 60 * 1000,
    allDay: false,
    sourceUid: null,
    ...overrides,
  };
}

describe("iCalendar export", () => {
  it("writes a timed event in UTC with escaped text and a stable UID", () => {
    const item = event({
      projectId: BIOLOGY.id,
      title: "Lecture, week 1; Q&A\nBring notes",
      body: "First line\nSecond, line",
      location: "Room 4; Lab",
      url: "https://example.com/a,b",
      sourceUid: "lecture-1@example.com",
    });

    const result = buildIcsExport([item], [BIOLOGY], { projectId: BIOLOGY.id, now: NOW });

    expect(result.count).toBe(1);
    expect(result.calendarName).toBe("Biology 101");
    expect(result.text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(result.text.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(result.text).toContain("X-WR-CALNAME:Biology 101");
    expect(result.text).toContain("UID:lecture-1@example.com");
    expect(result.text).toContain("DTSTAMP:20260115T120000Z");
    expect(result.text).toContain("DTSTART:20260115T140000Z");
    expect(result.text).toContain("DTEND:20260115T150000Z");
    expect(result.text).toContain("SUMMARY:Lecture\\, week 1\\; Q&A\\nBring notes");
    expect(result.text).toContain("DESCRIPTION:First line\\nSecond\\, line");
    expect(result.text).toContain("LOCATION:Room 4\\; Lab");
    expect(result.text).toContain("URL:https://example.com/a,b");
    expect(result.fileName).toMatch(/^tempo-biology-101-\d{4}-\d{2}-\d{2}\.ics$/);
  });

  it("writes an all-day event with an exclusive DTEND", () => {
    const item = event({
      title: "Reading week",
      allDay: true,
      start: new Date(2026, 0, 13).getTime(),
      end: new Date(2026, 0, 15, 23, 59, 59, 999).getTime(),
    });

    const result = buildIcsExport([item], [], { now: NOW });

    expect(result.text).toContain("DTSTART;VALUE=DATE:20260113");
    expect(result.text).toContain("DTEND;VALUE=DATE:20260116");
    expect(result.text).not.toContain("DTSTART:20260113");
  });

  it("keeps recurrence, moves overrides and turns cancelled instances into EXDATE", () => {
    const start = new Date(2026, 0, 13).getTime();
    const master = event({
      id: "m",
      projectId: BIOLOGY.id,
      title: "Biology lecture",
      allDay: true,
      start,
      end: start,
      recurrence: { rrule: "FREQ=WEEKLY;BYDAY=TU" },
    });
    const cancelled = event({
      id: "c",
      projectId: BIOLOGY.id,
      title: "CANCELLED SENTINEL",
      allDay: true,
      start: new Date(2026, 0, 20).getTime(),
      end: new Date(2026, 0, 20).getTime(),
      recurrenceParentId: "m",
      originalStart: new Date(2026, 0, 20).getTime(),
      cancelled: true,
    });
    const moved = event({
      id: "x",
      projectId: BIOLOGY.id,
      title: "Moved lab",
      allDay: true,
      start: new Date(2026, 0, 29).getTime(),
      end: new Date(2026, 0, 29).getTime(),
      recurrenceParentId: "m",
      originalStart: new Date(2026, 0, 27).getTime(),
    });

    const result = buildIcsExport([master, cancelled, moved], [BIOLOGY], {
      projectId: BIOLOGY.id,
      now: NOW,
    });

    expect(result.count).toBe(2);
    expect(result.text).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
    expect(result.text).toContain("EXDATE;VALUE=DATE:20260120");
    expect(result.text).not.toContain("CANCELLED SENTINEL");
    expect(result.text).toContain("RECURRENCE-ID;VALUE=DATE:20260127");
    expect(result.text).toContain("DTSTART;VALUE=DATE:20260129");
    expect(result.text).toContain("SUMMARY:Moved lab");
    expect(result.text.match(/RRULE:/g)?.length).toBe(1);
    expect(result.text.match(/UID:tempo-m@tempo\.local/g)?.length).toBe(2);

    const parsed = parseIcs(result.text);
    expect(parsed.entries).toHaveLength(2);
    const masterEntry = parsed.entries.find((entry) => entry.recurrenceId == null);
    expect(masterEntry?.exdates).toContain(new Date(2026, 0, 20).getTime());
    const movedEntry = parsed.entries.find((entry) => entry.recurrenceId != null);
    expect(movedEntry?.recurrenceId).toBe(new Date(2026, 0, 27).getTime());
    expect(movedEntry?.title).toBe("Moved lab");
  });

  it("keeps timed recurrence exceptions in UTC", () => {
    const master = event({
      id: "tm",
      title: "Standup",
      start: Date.UTC(2026, 0, 13, 14, 0, 0),
      end: Date.UTC(2026, 0, 13, 14, 30, 0),
      recurrence: { rrule: "FREQ=DAILY" },
    });
    const cancelled = event({
      id: "tc",
      title: "Cancelled standup",
      start: Date.UTC(2026, 0, 14, 14, 0, 0),
      end: Date.UTC(2026, 0, 14, 14, 30, 0),
      recurrenceParentId: "tm",
      originalStart: Date.UTC(2026, 0, 14, 14, 0, 0),
      cancelled: true,
    });
    const moved = event({
      id: "tx",
      title: "Moved standup",
      start: Date.UTC(2026, 0, 15, 16, 0, 0),
      end: Date.UTC(2026, 0, 15, 16, 30, 0),
      recurrenceParentId: "tm",
      originalStart: Date.UTC(2026, 0, 15, 14, 0, 0),
    });

    const result = buildIcsExport([master, cancelled, moved], [], { now: NOW });

    expect(result.count).toBe(2);
    expect(result.text).toContain("EXDATE:20260114T140000Z");
    expect(result.text).toContain("RECURRENCE-ID:20260115T140000Z");
    expect(result.text).toContain("DTSTART:20260115T160000Z");
    expect(result.text).not.toContain("DTSTART:20260115T140000Z");
  });

  it("exports one calendar or all calendars", () => {
    const biology = event({
      id: "b",
      title: "Biology lecture",
      projectId: BIOLOGY.id,
    });
    const history = event({
      id: "h",
      title: "History seminar",
      projectId: HISTORY.id,
      start: Date.UTC(2026, 0, 16, 9, 0, 0),
      end: Date.UTC(2026, 0, 16, 10, 0, 0),
    });

    const one = buildIcsExport([biology, history], [BIOLOGY, HISTORY], {
      projectId: BIOLOGY.id,
      now: NOW,
    });
    expect(one.count).toBe(1);
    expect(one.calendarName).toBe("Biology 101");
    expect(one.text).toContain("SUMMARY:Biology lecture");
    expect(one.text).not.toContain("SUMMARY:History seminar");
    expect(one.text).toContain("X-WR-CALNAME:Biology 101");

    const all = buildIcsExport([biology, history], [BIOLOGY, HISTORY], { now: NOW });
    expect(all.count).toBe(2);
    expect(all.calendarName).toBe("Tempo");
    expect(all.fileName).toMatch(/^tempo-calendar-\d{4}-\d{2}-\d{2}\.ics$/);
    expect(all.text).toContain("SUMMARY:Biology lecture");
    expect(all.text).toContain("SUMMARY:History seminar");
  });

  it("exports only live events, not tasks", () => {
    const live = event({ id: "live", title: "Live" });
    const task: Item = { ...event({ id: "task", title: "Task" }), type: "task" };
    const deleted = event({ id: "deleted", title: "Deleted", deletedAt: NOW });

    const result = buildIcsExport([live, task, deleted], [], { now: NOW });

    expect(result.count).toBe(1);
    expect(result.text).toContain("SUMMARY:Live");
    expect(result.text).not.toContain("SUMMARY:Task");
    expect(result.text).not.toContain("SUMMARY:Deleted");
  });

  it("folds long lines at 75 UTF-8 octets and unfolds back to one line", () => {
    const title = `${"A".repeat(100)}🙂${"B".repeat(100)}`;
    const result = buildIcsExport([event({ title })], [], { now: NOW });
    const lines = result.text.split("\r\n");

    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }

    const index = lines.findIndex((line) => line.startsWith("SUMMARY:"));
    expect(index).toBeGreaterThanOrEqual(0);
    let unfolded = lines[index];
    for (let next = index + 1; next < lines.length && lines[next].startsWith(" "); next += 1) {
      unfolded += lines[next].slice(1);
    }
    expect(unfolded).toBe(`SUMMARY:${title}`);
    expect(result.text).toContain("\r\n ");
  });
});
