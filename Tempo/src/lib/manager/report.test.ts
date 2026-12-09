import { describe, expect, it } from "vitest";
import { buildWeeklyReport } from "./report";
import type { Proposal, RunLog } from "./types";

const NOW = new Date(2027, 2, 10, 12, 0, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function proposal(
  id: string,
  status: Proposal["status"],
  actionClass: string,
  decidedAt: number | null,
  createdAt = decidedAt ?? NOW,
): Proposal {
  return {
    id,
    kind: "create_event",
    actionClass,
    payload: { title: id },
    applied: status === "auto_applied" || status === "accepted" ? { title: id } : null,
    rationale: "Because the text named it.",
    confidence: 0.9,
    sourceKind: "quick_add",
    sourceRef: null,
    status,
    undoPayload: null,
    createdAt,
    decidedAt,
  };
}

function run(id: string, startedAt: number, tokensIn: number, tokensOut: number): RunLog {
  return {
    id,
    trigger: "morning",
    startedAt,
    endedAt: startedAt + 1000,
    model: "test",
    tokensIn,
    tokensOut,
    actions: 1,
    status: "ok",
    error: null,
  };
}

describe("weekly manager report", () => {
  it("counts decisions, waiting work, failures and tokens", () => {
    const report = buildWeeklyReport(
      [
        proposal("a", "auto_applied", "create_event_from_text", NOW - 2 * DAY),
        proposal("b", "auto_applied", "create_event_from_text", NOW - 1 * DAY),
        proposal("c", "accepted", "create_task_from_text", NOW - 3 * DAY),
        proposal("d", "undone", "create_event_from_text", NOW - 4 * DAY),
        proposal("e", "rejected", "update_item_from_text", NOW - 5 * DAY),
        proposal("f", "pending", "create_event_from_text", null, NOW - 6 * DAY),
        proposal("old", "accepted", "create_task_from_text", NOW - 8 * DAY),
      ],
      [
        run("r1", NOW - 2 * DAY, 100, 20),
        run("r2", NOW - 1 * DAY, 80, 10),
        { ...run("r3", NOW - 3 * DAY, 50, 5), status: "error" as const },
      ],
      NOW,
    );

    expect(report).toMatchObject({
      filed: 5,
      autoApplied: 2,
      accepted: 1,
      undone: 1,
      dismissed: 1,
      waiting: 1,
      runs: 3,
      failedRuns: 1,
      tokens: 265,
      tokensPerDay: 38,
    });
    expect(report.actions[0]).toMatchObject({
      actionClass: "create_event_from_text",
      total: 3,
      undone: 1,
      dismissed: 0,
    });
    expect(report.actions.find((row) => row.actionClass === "update_item_from_text")).toMatchObject({
      total: 1,
      dismissed: 1,
    });
  });

  it("still counts an undone auto-applied action as auto-applied", () => {
    const report = buildWeeklyReport(
      [
        {
          ...proposal("a", "undone", "create_event_from_text", NOW - DAY),
          autoApplied: true,
        },
      ],
      [],
      NOW,
    );
    expect(report).toMatchObject({ autoApplied: 1, undone: 1, filed: 1 });
  });

  it("counts a corrected auto-applied row as something it got wrong", () => {
    const report = buildWeeklyReport(
      [
        {
          ...proposal("a", "auto_applied", "create_event_from_text", NOW - DAY),
          correctedAt: NOW - DAY / 2,
        },
      ],
      [],
      NOW,
    );
    expect(report).toMatchObject({ autoApplied: 1, corrected: 1, filed: 1 });
    expect(report.actions[0]).toMatchObject({ corrected: 1 });
  });

  it("is empty when nothing happened in the window", () => {
    expect(buildWeeklyReport([], [], NOW)).toMatchObject({
      filed: 0,
      waiting: 0,
      runs: 0,
      tokens: 0,
      tokensPerDay: 0,
      actions: [],
    });
  });

  it("uses the requested window length", () => {
    const report = buildWeeklyReport(
      [proposal("a", "accepted", "create_event_from_text", NOW - 10 * DAY)],
      [run("r", NOW - 10 * DAY, 100, 50)],
      NOW,
      14,
    );
    expect(report).toMatchObject({ filed: 1, runs: 1, tokens: 150, tokensPerDay: 11 });
  });
});
