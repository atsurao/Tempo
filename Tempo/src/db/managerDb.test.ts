import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearAllData, createItem, db, updateItem } from "./db";
import { buildBackup, parseBackup, restoreBackup } from "../lib/backup";
import {
  ManagerError,
  acceptProposal,
  applyProposal,
  createPreference,
  createProposal,
  finishRun,
  getProposal,
  listPreferences,
  listProposals,
  listRuns,
  setPreferenceStatus,
  recordManagerCorrection,
  recordOutcome,
  rejectProposal,
  startRun,
  trustFor,
  undoProposal,
  type NewProposal,
} from "./managerDb";

const START = Date.UTC(2027, 2, 3, 18, 40);
const HOUR = 3_600_000;

function intent(patch: Partial<NewProposal> = {}): NewProposal {
  return {
    kind: "create_event",
    actionClass: "create_event_manual",
    payload: { title: "Flight AA123", start: START, end: START + 2 * HOUR },
    rationale: "From the confirmation.",
    confidence: 0.93,
    ...patch,
  };
}

describe("managerDb", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await clearAllData();
  });

  it("applies a creation and records everything an undo needs", async () => {
    const proposal = await createProposal(intent());
    expect(proposal.status).toBe("pending");
    expect(proposal.applied).toBeNull();

    const applied = await applyProposal(proposal.id, { status: "auto_applied" });
    expect(applied.status).toBe("auto_applied");
    expect(applied.undoPayload?.created).toHaveLength(1);
    expect(applied.undoPayload?.previous).toHaveLength(0);

    const itemId = applied.undoPayload?.created[0] as string;
    const item = await db.items.get(itemId);
    expect(item).toMatchObject({ type: "event", title: "Flight AA123", start: START });
    expect(item?.end).toBe(START + 2 * HOUR);
  });

  it("undoes a creation by removing exactly that row", async () => {
    const proposal = await createProposal(intent());
    const applied = await applyProposal(proposal.id, { status: "accepted" });
    const itemId = applied.undoPayload?.created[0] as string;

    await undoProposal(proposal.id);

    // Hidden, not erased: a deletion still has to sync like any other.
    expect((await db.items.get(itemId))?.deletedAt).toBeTypeOf("number");
    expect((await getProposal(proposal.id))?.status).toBe("undone");
    expect(await db.proposals.count()).toBe(1);
  });

  it("restores the previous row when an edit is undone", async () => {
    const item = await createItem({ type: "task", title: "Draft", dueAt: START });
    const proposal = await createProposal(
      intent({ kind: "update_item", actionClass: "update_item_manual", payload: { targetId: item.id, title: "Final" } }),
    );

    await applyProposal(proposal.id, { status: "accepted" });
    expect((await db.items.get(item.id))?.title).toBe("Final");

    await undoProposal(proposal.id);
    const restored = await db.items.get(item.id);
    expect(restored?.title).toBe("Draft");
    expect(restored?.dueAt).toBe(START);
    expect(restored?.deletedAt).toBeFalsy();
  });

  it("keeps the user's edits as the applied state", async () => {
    const proposal = await createProposal(intent());
    const applied = await applyProposal(proposal.id, {
      status: "accepted",
      edits: { title: "Flight AA123 (seat 4A)", start: START + HOUR },
    });

    // The intent stays as the model proposed it; the edit lives in `applied`,
    // which is what preference learning diffs.
    expect(applied.payload.title).toBe("Flight AA123");
    expect(applied.applied?.title).toBe("Flight AA123 (seat 4A)");
    const itemId = applied.undoPayload?.created[0] as string;
    expect((await db.items.get(itemId))?.start).toBe(START + HOUR);
  });

  it("completes a task and undoes the completion", async () => {
    const item = await createItem({ type: "task", title: "Read chapter 4" });
    const proposal = await createProposal(
      intent({ kind: "complete_task", actionClass: "complete_task_manual", payload: { targetId: item.id } }),
    );

    await applyProposal(proposal.id, { status: "auto_applied" });
    expect((await db.items.get(item.id))?.status).toBe("done");

    await undoProposal(proposal.id);
    expect((await db.items.get(item.id))?.status).toBe("todo");
    expect((await db.items.get(item.id))?.completedAt).toBeFalsy();
  });

  it("records a post-apply correction as an edit and folds it into applied", async () => {
    const proposal = await createProposal(intent());
    await applyProposal(proposal.id, { status: "auto_applied" });

    const corrected = await recordManagerCorrection(proposal.id, { title: "Flight AA124" });
    expect(corrected?.applied).toMatchObject({ title: "Flight AA124" });
    expect(corrected?.payload.title).toBe("Flight AA123");
    expect(corrected?.correctedAt).toBeTypeOf("number");
    expect((await trustFor("create_event_manual")).edits).toBe(1);
  });

  it("treats an undo as a rejection signal", async () => {
    let trust = await trustFor("create_event_manual");
    for (let index = 0; index < 5; index += 1) {
      trust = await recordOutcome("create_event_manual", "accept");
    }
    expect(trust.level).toBe("auto");

    const proposal = await createProposal(intent());
    await applyProposal(proposal.id, { status: "auto_applied" });
    await undoProposal(proposal.id);

    const demoted = await trustFor("create_event_manual");
    expect(demoted.level).toBe("ask");
    expect(demoted.rejects).toBe(1);
    expect(demoted.asksRemaining).toBe(3);
  });

  it("refuses to decide the same proposal twice", async () => {
    const proposal = await createProposal(intent());
    await applyProposal(proposal.id, { status: "accepted" });

    await expect(applyProposal(proposal.id, { status: "accepted" })).rejects.toBeInstanceOf(
      ManagerError,
    );
    await expect(rejectProposal(proposal.id)).rejects.toBeInstanceOf(ManagerError);
    await expect(undoProposal(proposal.id)).resolves.toBeTruthy();
    await expect(undoProposal(proposal.id)).rejects.toBeInstanceOf(ManagerError);
  });

  it("rejects a proposal without touching the store", async () => {
    const proposal = await createProposal(intent());
    const rejected = await rejectProposal(proposal.id);

    expect(rejected.status).toBe("rejected");
    expect(rejected.applied).toBeNull();
    expect(await db.items.count()).toBe(0);
    expect((await listProposals("pending")).length).toBe(0);
    expect((await listProposals("rejected")).length).toBe(1);
  });

  it("promotes trust on clean accepts and drops it on a reject", async () => {
    expect((await trustFor("wear_a_hat")).level).toBe("ask");

    let row = await trustFor("create_event_manual");
    for (let index = 0; index < 5; index += 1) row = await recordOutcome("create_event_manual", "accept");
    expect(row.accepts).toBe(5);
    expect(row.level).toBe("auto");

    const demoted = await recordOutcome("create_event_manual", "reject");
    expect(demoted.level).toBe("ask");
    expect(demoted.asksRemaining).toBe(3);
  });

  it("feeds trust from the review path, not from auto-applied work", async () => {
    const proposal = await createProposal(intent());
    await applyProposal(proposal.id, { status: "auto_applied" });
    expect((await trustFor("create_event_manual")).accepts).toBe(0);

    for (let index = 0; index < 5; index += 1) {
      const next = await createProposal(intent());
      await acceptProposal(next.id);
    }
    const trust = await trustFor("create_event_manual");
    expect(trust.accepts).toBe(5);
    expect(trust.level).toBe("auto");
  });

  it("counts an edited accept as an edit, not as clean evidence", async () => {
    const proposal = await createProposal(intent());
    await acceptProposal(proposal.id, { title: "Changed my mind" });

    const trust = await trustFor("create_event_manual");
    expect(trust.accepts).toBe(0);
    expect(trust.edits).toBe(1);
  });

  it("rejects back to asking, and records the rejection", async () => {
    const proposal = await createProposal(intent());
    await rejectProposal(proposal.id);

    const trust = await trustFor("create_event_manual");
    expect(trust.rejects).toBe(1);
    expect(trust.level).toBe("ask");
    expect(trust.asksRemaining).toBe(3);
  });

  it("keeps preferences as proposals until they are made standing", async () => {
    const preference = await createPreference({
      domain: "duration",
      statement: "default new events to 30 minutes",
      evidenceProposalIds: ["p1", "p2", "p3"],
    });
    expect(preference.status).toBe("proposed");
    expect(preference.evidenceCount).toBe(3);

    const active = await setPreferenceStatus(preference.id, "active");
    expect(active.status).toBe("active");
    expect((await listPreferences("active")).map((row) => row.id)).toEqual([preference.id]);
    expect(await listPreferences("proposed")).toHaveLength(0);
  });

  it("refuses to undo over an edit made after the proposal applied", async () => {
    const proposal = await createProposal(intent());
    const applied = await applyProposal(proposal.id, { status: "auto_applied" });
    const itemId = applied.undoPayload?.created[0] as string;

    await new Promise((resolve) => setTimeout(resolve, 5));
    await updateItem(itemId, { title: "Mine now" });

    await expect(undoProposal(proposal.id)).rejects.toThrow(/changed after/);
    expect((await db.items.get(itemId))?.title).toBe("Mine now");
  });

  it("carries manager rows through a JSON backup", async () => {
    await createProposal(intent());
    await createPreference({ domain: "duration", statement: "thirty minutes by default" });

    const { json } = await buildBackup();
    const parsed = parseBackup(json);
    expect(parsed.version).toBe(7);
    expect(parsed.proposals).toHaveLength(1);
    expect(parsed.preferences).toHaveLength(1);

    await clearAllData();
    await restoreBackup(parsed, "replace");
    expect(await db.proposals.count()).toBe(1);
    expect(await db.preferences.count()).toBe(1);
  });

  it("opens and closes a run log, even with a failure", async () => {
    const run = await startRun("on_demand");
    expect(run.endedAt).toBeNull();

    const closed = await finishRun(run.id, { actions: 2 });
    expect(closed.endedAt).not.toBeNull();
    expect(closed.status).toBe("ok");
    expect(closed.actions).toBe(2);

    const failed = await startRun("evening");
    const withError = await finishRun(failed.id, { status: "error", error: "model timed out" });
    expect(withError.error).toBe("model timed out");

    const runs = await listRuns();
    expect(runs[0].id).toBe(failed.id);
    expect(runs[1].id).toBe(run.id);
  });
});
