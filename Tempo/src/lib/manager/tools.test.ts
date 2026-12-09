import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearAllData, createItem, db } from "../../db/db";
import { createTools, ManagerToolError } from "./tools";

const DAY = new Date(2027, 2, 3, 0, 0, 0, 0).getTime();
const HOUR = 3_600_000;
const store = () => db.items.toArray();

interface Slot {
  start: number;
  end: number;
}

describe("manager tools", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await clearAllData();
  });

  it("gives a read-only run no write tools at all", async () => {
    const tools = createTools({ items: store, readOnly: true });

    expect(tools.names()).toEqual(["getItems", "findFreeSlots", "summarize", "finish"]);
    await expect(
      tools.call("createEvent", { title: "x", start: DAY, end: DAY + HOUR }),
    ).rejects.toBeInstanceOf(ManagerToolError);
    await expect(tools.call("createEvent", { title: "x", start: DAY, end: DAY + HOUR })).rejects.toThrow(
      /read-only/,
    );
    await expect(tools.call("completeTask", { targetId: "i1" })).rejects.toThrow(/read-only/);
    await expect(tools.call("askUser", { question: "?" })).rejects.toThrow(/read-only/);
    await expect(tools.call("createTask", { title: "x" })).rejects.toThrow(/read-only/);
  });

  it("never writes to the store from a write tool either", async () => {
    const tools = createTools({ items: store });
    const proposed = (await tools.call("createEvent", {
      title: "Flight",
      start: DAY + 9 * HOUR,
      end: DAY + 10 * HOUR,
    })) as { kind: string; actionClass: string };

    expect(proposed).toMatchObject({ kind: "create_event", actionClass: "create_event_manual" });
    expect(await db.items.count()).toBe(0);
  });

  it("proposes a task without a date and does not write it", async () => {
    const tools = createTools({ items: store });
    const proposed = (await tools.call("createTask", { title: "Finish the report" })) as {
      kind: string;
      actionClass: string;
      payload: { title: string; dueAt?: number };
    };

    expect(proposed).toMatchObject({
      kind: "create_task",
      actionClass: "create_task_manual",
      payload: { title: "Finish the report" },
    });
    expect(proposed.payload.dueAt).toBeUndefined();
    expect(await db.items.count()).toBe(0);
  });

  it("returns only the items overlapping the range", async () => {
    await createItem({ type: "event", title: "Standup", start: DAY + 9 * HOUR, end: DAY + 9.5 * HOUR });
    await createItem({ type: "task", title: "Later", dueAt: DAY + 5 * 24 * HOUR });
    await createItem({ type: "task", title: "Gone", deletedAt: DAY });

    const tools = createTools({ items: store });
    const rows = (await tools.call("getItems", {
      from: DAY + 8 * HOUR,
      to: DAY + 11 * HOUR,
    })) as Array<{ title: string }>;

    expect(rows.map((row) => row.title)).toEqual(["Standup"]);
  });

  it("finds the first free hour and skips a busy one", async () => {
    await createItem({
      type: "event",
      title: "Lecture",
      start: DAY + 9 * HOUR,
      end: DAY + 10 * HOUR,
    });

    const tools = createTools({ items: store, now: () => DAY });
    const slots = (await tools.call("findFreeSlots", {
      from: DAY,
      to: DAY + 24 * HOUR,
      durationMin: 60,
    })) as Slot[];

    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0].start).toBe(DAY + 8 * HOUR);
    expect(slots.some((slot) => slot.start === DAY + 9 * HOUR)).toBe(false);
    for (const slot of slots) {
      expect(slot.end - slot.start).toBe(HOUR);
      expect(slot.start >= DAY + 8 * HOUR && slot.end <= DAY + 20 * HOUR).toBe(true);
    }
  });

  it("summarises counts without inventing rows", async () => {
    await createItem({ type: "event", title: "A", start: DAY + 9 * HOUR, end: DAY + 10 * HOUR });
    await createItem({ type: "task", title: "B", dueAt: DAY + 11 * HOUR });

    const summary = (await createTools({ items: store }).call("summarize", {
      from: DAY,
      to: DAY + 24 * HOUR,
    })) as { total: number; event: number; task: number };

    expect(summary).toMatchObject({ total: 2, event: 1, task: 1 });
  });

  it("rejects a malformed write instead of recording nonsense", async () => {
    const tools = createTools({ items: store });
    await expect(
      tools.call("createEvent", { title: "x", start: DAY + HOUR, end: DAY }),
    ).rejects.toThrow(/end after it starts/);
    await expect(tools.call("createEvent", { title: "", start: DAY, end: DAY + HOUR })).rejects.toThrow(
      /title/,
    );
    await expect(tools.call("nope", {})).rejects.toThrow(/no tool/);
  });
});
