import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelOccurrence,
  clearAllData,
  createItem,
  db,
  overrideOccurrence,
  restoreCancelledOccurrence,
  syncedTransaction,
} from "./db";
import { buildOccurrences } from "../lib/occurrences";

const at = (day: number, hour = 9, minute = 0) =>
  new Date(2026, 9, day, hour, minute).getTime();

const windowFrom = at(1);
const windowTo = new Date(2026, 10, 30, 23, 59).getTime();

async function weeklyEvent() {
  return createItem({
    type: "event",
    title: "Standup",
    start: at(12),
    end: at(12, 10),
    recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=5" },
  });
}

describe("deleting one occurrence of a recurring event", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await db.syncDevice.clear();
    await clearAllData();
  });

  it("removes only the chosen occurrence from a plain series", async () => {
    const master = await weeklyEvent();
    const before = buildOccurrences([master], windowFrom, windowTo);
    expect(before).toHaveLength(5);
    const target = before[1].originalStart!;

    const cancelled = await cancelOccurrence(master, target);

    const after = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(after).toHaveLength(4);
    expect(after.some((occ) => occ.originalStart === target)).toBe(false);
    expect(after.map((occ) => occ.originalStart)).toEqual(
      before
        .map((occ) => occ.originalStart)
        .filter((start) => start !== target),
    );

    await restoreCancelledOccurrence(cancelled);
    expect(buildOccurrences(await db.items.toArray(), windowFrom, windowTo)).toHaveLength(5);
  });

  it("cancels every duplicate exception for one slot and restores them all", async () => {
    const master = await weeklyEvent();
    const target = buildOccurrences([master], windowFrom, windowTo)[1].originalStart!;
    const now = Date.now();
    await syncedTransaction([db.items], async (tx) => {
      for (const id of ["dup-a", "dup-b"]) {
        await tx.put("items", {
          ...master,
          id,
          title: id,
          recurrenceParentId: master.id,
          originalStart: target,
          recurrence: null,
          cancelled: false,
          createdAt: now,
          updatedAt: now,
        });
      }
    });

    const cancelled = await cancelOccurrence(master, target);
    const rows = await db.items
      .where("recurrenceParentId")
      .equals(master.id)
      .filter((item) => item.originalStart === target)
      .toArray();
    expect(rows).toHaveLength(2);
    expect(rows.every((item) => item.cancelled)).toBe(true);
    expect(buildOccurrences(await db.items.toArray(), windowFrom, windowTo)).toHaveLength(4);

    await restoreCancelledOccurrence(cancelled);
    const restored = await db.items.bulkGet(["dup-a", "dup-b"]);
    expect(restored.map((item) => item?.cancelled)).toEqual([false, false]);
    expect(buildOccurrences(await db.items.toArray(), windowFrom, windowTo)).toHaveLength(5);
  });

  it("removes one occurrence of an all-day recurring event", async () => {
    const master = await createItem({
      type: "event",
      title: "Holiday",
      allDay: true,
      start: at(12, 0),
      end: at(12, 23, 59),
      recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=5" },
    });
    const before = buildOccurrences([master], windowFrom, windowTo);
    expect(before).toHaveLength(5);
    const target = before[2].originalStart!;

    await cancelOccurrence(master, target);

    const after = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(after).toHaveLength(4);
    expect(after.some((occ) => occ.originalStart === target)).toBe(false);
  });

  it("removes one occurrence of a repeating task block", async () => {
    const task = await createItem({
      type: "task",
      title: "Practice",
      status: "todo",
      start: at(12, 15),
      end: at(12, 16),
      timeblocks: [
        {
          id: "weekly",
          start: at(12, 15),
          end: at(12, 16),
          recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=5" },
        },
      ],
    });
    const before = buildOccurrences([task], windowFrom, windowTo);
    expect(before).toHaveLength(5);
    const target = before[1].originalStart!;

    await cancelOccurrence(task, target);

    const after = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(after).toHaveLength(4);
    expect(after.some((occ) => occ.originalStart === target)).toBe(false);
  });

  it("keeps a slot hidden if a stale active duplicate survives a sync", async () => {
    const master = await weeklyEvent();
    const target = buildOccurrences([master], windowFrom, windowTo)[1].originalStart!;
    const stale = {
      ...master,
      id: "dup-active",
      recurrenceParentId: master.id,
      originalStart: target,
      recurrence: null,
      cancelled: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const cancelled = {
      ...stale,
      id: "dup-cancelled",
      cancelled: true,
    };

    const occs = buildOccurrences([master, stale, cancelled], windowFrom, windowTo);
    expect(occs).toHaveLength(4);
    expect(occs.some((occ) => occ.originalStart === target)).toBe(false);
  });

  it("removes an occurrence that already has a moved exception", async () => {
    const master = await weeklyEvent();
    const target = buildOccurrences([master], windowFrom, windowTo)[1].originalStart!;

    await overrideOccurrence(master, target, {
      title: "Moved standup",
      start: at(12, 15),
      end: at(12, 16),
    });
    const moved = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(moved.find((occ) => occ.originalStart === target)?.start).toBe(at(12, 15));

    const cancelled = await cancelOccurrence(master, target);

    const after = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(after).toHaveLength(4);
    expect(after.some((occ) => occ.originalStart === target)).toBe(false);

    await restoreCancelledOccurrence(cancelled);
    const restored = buildOccurrences(await db.items.toArray(), windowFrom, windowTo);
    expect(restored).toHaveLength(5);
    expect(restored.find((occ) => occ.originalStart === target)).toMatchObject({
      start: at(12, 15),
      item: { title: "Moved standup" },
    });
  });
});
