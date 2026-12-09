import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearAllData, createItem, db, updateItem } from "../../db/db";
import { DiskSyncFolder } from "./diskFolder";
import { SyncEngine } from "./engine";
import { buildSnapshot, parseBatch, type MergeState } from "./merge";
import { SyncBootstrapError, SyncReplica, type ReplicaDump } from "./replica";
import { SYNC_DATA_VERSION, type SyncDeviceRow } from "./types";

/**
 * The agent is only worth building if the app accepts what it writes. These
 * tests drive the production engine on one side and the real replica on the
 * other, over an actual folder — no fake adapter, no second format.
 */

const WORKSPACE = "ws_agent";
const roots: string[] = [];

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tempo-agent-"));
  roots.push(root);
  const folder = new DiskSyncFolder(root, { localDeviceId: "mac" });
  await folder.createWorkspace(WORKSPACE, "mac");
  // Exactly what setup.ts leaves behind: a snapshot at sequence 0. A folder
  // without it is not a folder the app produces.
  const empty: MergeState = new Map();
  const snapshot = buildSnapshot(empty, {
    workspaceId: WORKSPACE,
    deviceId: "mac",
    seq: 0,
    included: { mac: 0 },
    createdAt: 1,
  });
  await folder.writeSnapshot("mac", 0, JSON.stringify(snapshot));
  const device: SyncDeviceRow = {
    key: "local",
    deviceId: "mac",
    installId: "install-mac",
    workspaceId: WORKSPACE,
    deviceName: "Mac",
    lastSeq: 0,
    lastSnapshotSeq: 0,
    enabled: true,
    folderKind: "folder",
    folderLabel: null,
  };
  await db.syncDevice.put(device);
  return { root, engine: new SyncEngine(folder) };
}

function agentAt(root: string): SyncReplica {
  return new SyncReplica(
    new DiskSyncFolder(root, { localDeviceId: "tempo-agent" }),
    "tempo-agent",
    WORKSPACE,
    { clock: Date.now() },
  );
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the agent as a sync peer", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await db.syncDevice.clear();
    await clearAllData();
  });

  it("reads the app's work and lands its own row in the app", async () => {
    const { root, engine } = await setup();
    const item = await createItem({ type: "task", title: "Plan the week" });
    await engine.flush();

    const agent = agentAt(root);
    await agent.pull();
    expect(agent.get("items", item.id)?.title).toBe("Plan the week");

    const start = Date.UTC(2027, 2, 3, 18, 40);
    const batch = agent.put("items", {
      id: "i_agent_flight",
      type: "event",
      title: "Flight AA123",
      start,
      end: start + 330 * 60_000,
      createdAt: start,
      updatedAt: start,
    });
    expect(batch?.ops).toHaveLength(1);
    await agent.flush();

    // The file on disk is an ordinary journal batch, not an agent dialect.
    const text = await readFile(join(root, "devices", "tempo-agent", "ops", "00000001.json"), "utf8");
    const written = parseBatch(text, WORKSPACE);
    expect(written.deviceId).toBe("tempo-agent");
    expect(written.dataVersion).toBe(SYNC_DATA_VERSION);

    await engine.pull();
    expect((await db.items.get("i_agent_flight"))?.title).toBe("Flight AA123");
    expect((await db.items.get(item.id))?.title).toBe("Plan the week");
  });

  it("keeps its sequence and rows across a restart", async () => {
    const { root, engine } = await setup();
    const agent = agentAt(root);
    await agent.pull();
    agent.put("items", { id: "i_one", type: "task", title: "One" });
    await agent.flush();

    // What the CLI persists between runs: a plain dump, reloaded into a fresh
    // process. A new replica without it would reuse sequence 1 and collide.
    const dump = JSON.parse(JSON.stringify(agent.dump())) as ReplicaDump;
    const restarted = SyncReplica.restore(
      new DiskSyncFolder(root, { localDeviceId: "tempo-agent" }),
      "tempo-agent",
      WORKSPACE,
      dump,
      { clock: Date.now() },
    );
    await restarted.pull();
    expect(restarted.get("items", "i_one")?.title).toBe("One");

    restarted.put("items", { id: "i_two", type: "task", title: "Two" });
    await restarted.flush();
    expect(restarted.seq).toBe(2);

    await engine.pull();
    expect((await db.items.get("i_one"))?.title).toBe("One");
    expect((await db.items.get("i_two"))?.title).toBe("Two");
  });

  it("rebuilds its own history when its state file is lost", async () => {
    const { root } = await setup();
    const agent = agentAt(root);
    await agent.pull();
    agent.put("items", { id: "i_keep", type: "task", title: "Kept" });
    await agent.flush();

    // No dump: the CLI has to read the folder and adopt what it already wrote,
    // or its next write would reuse sequence 1 and collide.
    const rebuilt = agentAt(root);
    await rebuilt.adoptOwnHistory();
    expect(rebuilt.seq).toBe(1);
    expect(rebuilt.get("items", "i_keep")?.title).toBe("Kept");

    // The app's seq-0 snapshot is still there; pulling it must not demand a
    // replace-from-sync choice the CLI cannot offer.
    await rebuilt.pull();
    expect(rebuilt.get("items", "i_keep")?.title).toBe("Kept");

    rebuilt.put("items", { id: "i_next", type: "task", title: "Next" });
    await rebuilt.flush();
    expect(rebuilt.seq).toBe(2);
  });

  it("accepts a compacted peer only when told to replace", async () => {
    const { root } = await setup();
    const agent = agentAt(root);
    agent.put("items", { id: "i_agent", type: "task", title: "Agent" });
    await agent.flush();

    // A peer that compacted past its early batches, as the app does after
    // thirty days.
    const mac = new SyncReplica(
      new DiskSyncFolder(root, { localDeviceId: "mac" }),
      "mac",
      WORKSPACE,
      { clock: Date.now() },
    );
    await mac.pull();
    mac.put("items", { id: "i_mac", type: "task", title: "Mac" });
    await mac.flush();
    await mac.writeSnapshot();
    await mac.compact(Date.now() + 31 * 86_400_000);

    const rebuilt = agentAt(root);
    await rebuilt.adoptOwnHistory();
    await expect(rebuilt.pull()).rejects.toBeInstanceOf(SyncBootstrapError);

    const replacing = SyncReplica.restore(
      new DiskSyncFolder(root, { localDeviceId: "tempo-agent" }),
      "tempo-agent",
      WORKSPACE,
      rebuilt.dump(),
      { clock: Date.now(), allowBootstrap: true },
    );
    await replacing.pull();
    expect(replacing.get("items", "i_agent")?.title).toBe("Agent");
    expect(replacing.get("items", "i_mac")?.title).toBe("Mac");
  });

  it("moves a manager row through the journal like any other", async () => {
    const { root, engine } = await setup();
    const agent = agentAt(root);
    await agent.pull();
    agent.put("proposals", {
      id: "p_1",
      kind: "create_event",
      actionClass: "create_event_from_email_explicit_datetime",
      payload: { title: "Flight" },
      applied: null,
      rationale: "From the confirmation.",
      confidence: 0.9,
      sourceKind: "email",
      sourceRef: "m_1",
      status: "pending",
      undoPayload: null,
      createdAt: 1,
      decidedAt: null,
    });
    await agent.flush();

    await engine.pull();
    expect((await db.proposals.get("p_1"))?.status).toBe("pending");
  });

  it("carries a failed run's long error and usage into the app", async () => {
    const { root, engine } = await setup();
    const agent = agentAt(root);
    await agent.pull();

    const error = `The model returned 429: ${'Requested 3000 tokens. '.repeat(40)}`;
    agent.put("runLog", {
      id: "r_failed",
      trigger: "mail_poll",
      startedAt: 1,
      endedAt: 2,
      model: "openai/gpt-oss-120b",
      tokensIn: 12_000,
      tokensOut: 800,
      usageReported: true,
      actions: 0,
      status: "error",
      error,
    });
    await agent.flush();

    await engine.pull();
    const landed = await db.runLog.get("r_failed");
    expect(landed).toMatchObject({
      status: "error",
      tokensIn: 12_000,
      tokensOut: 800,
      error,
    });
  });

  it("sees an edit the app makes after the agent booted", async () => {
    const { root, engine } = await setup();
    const item = await createItem({ type: "task", title: "Draft" });
    await engine.flush();

    const agent = agentAt(root);
    await agent.pull();
    expect(agent.get("items", item.id)?.title).toBe("Draft");

    await updateItem(item.id, { title: "Final" });
    await engine.flush();

    const fresh = agentAt(root);
    await fresh.pull();
    expect(fresh.get("items", item.id)?.title).toBe("Final");
  });
});
