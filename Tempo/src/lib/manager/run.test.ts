import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearAllData, db } from "../../db/db";
import { listRuns, undoProposal } from "../../db/managerDb";
import { runIntent } from "./run";
import type { ProposedAction } from "./tools";

const START = Date.UTC(2027, 2, 3, 18, 40);
const HOUR = 3_600_000;

function action(patch: Partial<ProposedAction> = {}): ProposedAction {
  return {
    kind: "create_event",
    actionClass: "create_event_manual",
    payload: { title: "Flight AA123", start: START, end: START + 2 * HOUR },
    rationale: "From the confirmation.",
    confidence: 0.93,
    ...patch,
  };
}

describe("runIntent", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await clearAllData();
  });

  it("applies a reversible add during the learning window", async () => {
    const outcome = await runIntent(action());

    expect(outcome.verdict).toBe("auto");
    expect(outcome.proposal.status).toBe("auto_applied");
    expect(await db.items.count()).toBe(1);

    const runs = await listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: "on_demand", status: "ok", actions: 1 });
    expect(runs[0].endedAt).not.toBeNull();

    const itemId = outcome.proposal.undoPayload?.created[0] as string;
    await undoProposal(outcome.proposal.id);
    expect((await db.items.get(itemId))?.deletedAt).toBeTypeOf("number");
    expect((await listRuns())[0].actions).toBe(1);
  });

  it("serializes overlapping runs instead of interleaving them", async () => {
    const outcomes = await Promise.all([runIntent(action()), runIntent(action()), runIntent(action())]);

    const runs = await listRuns();
    expect(runs).toHaveLength(3);
    expect(new Set(runs.map((run) => run.id)).size).toBe(3);
    expect(runs.every((run) => run.endedAt !== null)).toBe(true);
    expect(outcomes.every((outcome) => outcome.run.endedAt !== null)).toBe(true);
  });

  it("still asks outside the learning window", async () => {
    const outcome = await runIntent(action(), { learningMode: false });

    expect(outcome.verdict).toBe("ask");
    expect(outcome.proposal.status).toBe("pending");
    expect(await db.items.count()).toBe(0);
    expect((await listRuns())[0].actions).toBe(0);
  });

  it("never applies a hard-coded class, window or not", async () => {
    const outcome = await runIntent(
      action({ kind: "delete_item", actionClass: "delete_series", payload: { targetId: "i1" } }),
    );

    expect(outcome.verdict).toBe("never");
    expect(outcome.proposal.status).toBe("pending");
    expect(await db.items.count()).toBe(0);
  });

  it("asks when the intent would double-book", async () => {
    const outcome = await runIntent(action(), { conflicts: true });

    expect(outcome.verdict).toBe("ask");
    expect(outcome.proposal.status).toBe("pending");
  });

  it("does not lower the confidence bar to fit the window", async () => {
    const outcome = await runIntent(action({ confidence: 0.3 }));

    expect(outcome.verdict).toBe("ask");
    expect(await db.items.count()).toBe(0);
  });

  it("keeps a question in the queue instead of filing it as done", async () => {
    const outcome = await runIntent(
      action({
        kind: "question",
        actionClass: "ask_user",
        payload: { title: "Where is the exam?", question: "Where is the exam?", options: [] },
      }),
    );

    expect(outcome.verdict).toBe("ask");
    expect(outcome.proposal.status).toBe("pending");
  });

  it("leaves a mailbox change in the queue, even in the learning window", async () => {
    const outcome = await runIntent(
      action({
        kind: "label_email",
        actionClass: "label_email_manual",
        payload: { targetId: "m_1", title: "Newsletter", body: "News" },
      }),
    );

    expect(outcome.verdict).toBe("ask");
    expect(outcome.proposal.status).toBe("pending");
    expect(await db.items.count()).toBe(0);
  });
});
