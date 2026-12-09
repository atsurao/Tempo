import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskSyncFolder } from "../sync/diskFolder";
import { buildSnapshot, parseBatch, type MergeState } from "../sync/merge";
import { SyncReplica } from "../sync/replica";
import { performAsk, performQuickAdd, performRun, scheduledTrigger } from "../../../../tempo-agent/src/manager";
import { createWriter } from "../../../../tempo-agent/src/write";
import type { ProposedAction } from "./tools";
import type { AgentConfig } from "../../../../tempo-agent/src/config";
import { isQuietHours, localDay, parseEnvFile, saveSettings } from "../../../../tempo-agent/src/config";
import type { ModelClient, ModelReply } from "./model";
import type { AgentState } from "../../../../tempo-agent/src/runtime";
import { ManagerStore } from "../../../../tempo-agent/src/store";

const WORKSPACE = "ws_agent_run";
const NOW = new Date(2027, 2, 3, 9, 0, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const roots: string[] = [];

function config(patch: Partial<AgentConfig> = {}): AgentConfig {
  return {
    folder: null,
    device: "tempo-agent",
    statePath: "/tmp/unused.json",
    configPath: "/tmp/unused-agent.json",
    envPath: "/tmp/unused.env",
    lockPath: "/tmp/unused.lock",
    baseUrl: "https://example.test/v1",
    model: "test-model",
    apiKey: "test",
    imap: { host: "imap.gmail.com", port: 993, user: "", password: "" },
    watchLabels: [],
    allowlistedSenders: [],
    dailyTokenBudget: 150_000,
    askDailyBudget: 30_000,
    maxWritesPerRun: 10,
    quietHours: "22:00-08:00",
    learningMode: false,
    paused: false,
    emailEnabled: false,
    ...patch,
  };
}

function reply(patch: Partial<ModelReply> = {}): ModelReply {
  return { content: "", toolCalls: [], tokensIn: 10, tokensOut: 5, finishReason: "stop", ...patch };
}

const WRITE_TOOL_NAMES = new Set([
  "createEvent",
  "createTask",
  "updateItem",
  "completeTask",
  "askUser",
  "addPreference",
]);

function call(name: string, args: Record<string, unknown>, id = "c1") {
  const withRationale =
    WRITE_TOOL_NAMES.has(name) && !("rationale" in args)
      ? { ...args, rationale: "Test rationale." }
      : args;
  return {
    id,
    name,
    arguments: withRationale,
    raw: JSON.stringify(withRationale),
    parseError: null,
  };
}

function scripted(replies: ModelReply[]): ModelClient {
  let index = 0;
  return {
    model: "test-model",
    async complete() {
      return replies[index++] ?? reply({ content: "done" });
    },
  };
}

async function setup(trustAuto = false) {
  const root = await mkdtemp(join(tmpdir(), "tempo-agent-run-"));
  roots.push(root);
  const folder = new DiskSyncFolder(root, { localDeviceId: "mac" });
  await folder.createWorkspace(WORKSPACE, "mac");
  const empty: MergeState = new Map();
  const snapshot = buildSnapshot(empty, {
    workspaceId: WORKSPACE,
    deviceId: "mac",
    seq: 0,
    included: { mac: 0 },
    createdAt: 1,
  });
  await folder.writeSnapshot("mac", 0, JSON.stringify(snapshot));

  const replica = new SyncReplica(
    new DiskSyncFolder(root, { localDeviceId: "tempo-agent" }),
    "tempo-agent",
    WORKSPACE,
    { clock: NOW },
  );
  await replica.pull();

  if (trustAuto) {
    replica.transact((tx) =>
      tx.put("trust", {
        id: "create_event_manual",
        actionClass: "create_event_manual",
        asksRemaining: 0,
        accepts: 5,
        edits: 0,
        rejects: 0,
        level: "auto",
        updatedAt: NOW,
      }),
    );
    await replica.flush();
    await replica.pull();
  }

  const state: AgentState = {
    workspaceId: WORKSPACE,
    deviceId: "tempo-agent",
    dump: replica.dump(),
  };
  return { root, replica, state };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("headless manager run", () => {
  it("auto-applies under learned trust and writes the proposal with the item", async () => {
    const { replica, state } = await setup(true);
    const outcome = await performRun(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", {
                title: "Flight AA123",
                start: NOW + 9 * HOUR,
                end: NOW + 10 * HOUR,
                rationale: "The confirmation names this flight.",
              }),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added the flight." }, "c2")] }),
        ]),
        now: NOW,
      },
      { trigger: "on_demand", goal: "add the flight" },
    );

    expect(outcome.proposals).toHaveLength(1);
    const proposal = outcome.proposals[0];
    expect(proposal.status).toBe("auto_applied");
    expect(proposal.autoApplied).toBe(true);
    expect(proposal.applied?.title).toBe("Flight AA123");
    expect(proposal.rationale).toBe("The confirmation names this flight.");
    expect(replica.get("proposals", proposal.id)).toMatchObject({
      rationale: "The confirmation names this flight.",
    });
    expect(outcome.run).toMatchObject({ status: "ok", actions: 1, tokensIn: 20, tokensOut: 10 });

    const item = outcome.proposals[0].undoPayload?.created[0] as string;
    expect(replica.get("items", item)?.title).toBe("Flight AA123");

    // The proposal and the row it changed share one batch.
    const own = await replica.folder.listBatches("tempo-agent");
    let writeTables: string[] | null = null;
    for (const seq of own) {
      const text = await replica.folder.readBatch("tempo-agent", seq);
      const tables = parseBatch(text as string, WORKSPACE).ops.map((op) => op.table).sort();
      if (tables.includes("items")) writeTables = tables;
    }
    expect(writeTables).toEqual(["items", "proposals"]);

    // And undo hides the row instead of leaving it behind.
    const store = new ManagerStore(replica, () => NOW);
    store.undoProposal(proposal.id);
    expect(replica.get("items", item)).toMatchObject({ deletedAt: NOW });
    expect(replica.get("proposals", proposal.id)).toMatchObject({
      status: "undone",
      autoApplied: true,
      rationale: "The confirmation names this flight.",
    });
    expect(store.trustFor("create_event_manual")).toMatchObject({ rejects: 1, level: "ask" });
  });

  it.each(["morning", "evening"] as const)(
    "blocks scheduled review labels in every write shape during a %s run",
    async (trigger) => {
      const { replica, state } = await setup(false);
      const originalStart = NOW + 10 * HOUR;
      replica.transact((tx) =>
        tx.put("items", {
          id: "i_sweep",
          type: "event",
          title: "Evening sweep",
          start: originalStart,
          end: originalStart + HOUR,
          createdAt: NOW,
          updatedAt: NOW,
          tagIds: [],
          reminders: [],
          order: 1,
        } as never),
      );
      const outcome = await performRun(
        {
          config: config(),
          replica,
          state,
          client: scripted([
            reply({
              toolCalls: [
                call("createEvent", {
                  title: "Tuesday Morning Sweep",
                  start: NOW + 8 * HOUR,
                  end: NOW + 9 * HOUR,
                  rationale: "Schedule the review.",
                }),
                call(
                  "createTask",
                  { title: "Morning schedule review", rationale: "Add the review." },
                  "c2",
                ),
                call(
                  "createEvent",
                  {
                    title: "Daily sweep",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the daily review.",
                  },
                  "c3",
                ),
                call(
                  "createEvent",
                  {
                    title: "Morning Sweeps",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the morning review.",
                  },
                  "c4",
                ),
                call(
                  "createEvent",
                  {
                    title: "Evening-Sweep",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the evening review.",
                  },
                  "c5",
                ),
                call(
                  "createEvent",
                  {
                    title: "Morning planning sweep",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the planning review.",
                  },
                  "c6",
                ),
                call(
                  "createEvent",
                  {
                    title: "Tuesday sweep",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the Tuesday review.",
                  },
                  "c7",
                ),
                call(
                  "createEvent",
                  {
                    title: "Schedule review",
                    start: NOW + 11 * HOUR,
                    end: NOW + 12 * HOUR,
                    rationale: "Add the review.",
                  },
                  "c8",
                ),
                call(
                  "updateItem",
                  {
                    targetId: "i_sweep",
                    patch: { start: NOW + 13 * HOUR },
                    rationale: "Move the review.",
                  },
                  "c9",
                ),
                call(
                  "updateItem",
                  {
                    targetId: "i_sweep",
                    patch: { title: "" },
                    rationale: "Rename the review.",
                  },
                  "c10",
                ),
              ],
            }),
            reply({ toolCalls: [call("finish", { summary: "Checked the schedule." }, "c11")] }),
          ]),
          now: NOW,
        },
        // No sourceKind: the trigger itself must close this path.
        { trigger },
      );

      expect(outcome.proposals).toHaveLength(0);
      expect(outcome.run.actions).toBe(0);
      expect(outcome.summary).toBe("Checked the schedule.");
      expect(replica.list("items")).toHaveLength(1);
      expect(replica.get("items", "i_sweep")?.start).toBe(originalStart);
      expect(replica.list("proposals")).toHaveLength(0);
    },
  );

  it("still allows a real Morning review during a scheduled run", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performRun(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", {
                title: "Morning review",
                start: NOW + 8 * HOUR,
                end: NOW + 9 * HOUR,
                rationale: "The snapshot names this review.",
              }),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added the review." }, "c2")] }),
        ]),
        now: NOW,
      },
      { trigger: "morning" },
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.proposals[0].payload.title).toBe("Morning review");
  });

  it("stops treating every action as eligible after the 21-day window", async () => {
    const { replica, state } = await setup(false);
    state.learningStartedAt = NOW - 22 * DAY;
    const outcome = await performRun(
      {
        config: config({ learningMode: true }),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", {
                title: "After the window",
                start: NOW + 9 * HOUR,
                end: NOW + 10 * HOUR,
                rationale: "The text names it.",
              }),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Queued it." }, "c2")] }),
        ]),
        now: NOW,
      },
      { trigger: "on_demand", goal: "add it" },
    );

    expect(outcome.proposals[0].status).toBe("pending");
  });

  it("queues instead of applying when the class has not earned trust", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performRun(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [call("createEvent", { title: "Draft", start: NOW + 9 * HOUR, end: NOW + 10 * HOUR })],
          }),
          reply({ toolCalls: [call("finish", { summary: "Queued." }, "c2")] }),
        ]),
        now: NOW,
      },
      { trigger: "on_demand", goal: "add" },
    );
    expect(outcome.proposals[0].status).toBe("pending");
    expect(outcome.run.actions).toBe(1);
    expect(replica.list("items")).toHaveLength(0);
  });

  it("keeps the person's own line as a continuation card's source", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({ toolCalls: [call("askUser", { question: "Which evenings?" })] }),
        ]),
        now: NOW,
      },
      "The user has answered a question you asked earlier.\nQUESTION: Which evenings?\nANSWER: Tuesdays",
      "schedule study time for my exams",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.proposals[0]).toMatchObject({
      kind: "question",
      sourceExcerpt: "schedule study time for my exams",
    });
    expect(outcome.run.status).toBe("ok");
  });

  it("turns work with no time into a task", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createTask", {
                title: "Finish the report",
                rationale: "The request calls it a piece of work.",
              }),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added the task." }, "c2")] }),
        ]),
        now: NOW,
      },
      "finish the report",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.proposals[0]).toMatchObject({
      kind: "create_task",
      payload: { title: "Finish the report" },
      rationale: "The request calls it a piece of work.",
      status: "pending",
    });
    expect(outcome.run.status).toBe("ok");
  });

  it("records both explicitly requested times with the same title", async () => {
    const { replica, state } = await setup(false);
    const at = (day: number, hour: number) => {
      const date = new Date(NOW);
      date.setDate(date.getDate() + day);
      date.setHours(hour, 0, 0, 0);
      return date.getTime();
    };
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", { title: "Gym", start: at(6, 9), end: at(6, 10) }),
            ],
          }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                { title: "Gym", start: at(1, 18), end: at(1, 19) },
                "c2",
              ),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added both sessions." }, "c3")] }),
        ]),
        now: NOW,
      },
      "gym tuesday 9am and thursday 6pm",
    );

    expect(outcome.proposals).toHaveLength(2);
  });

  it("skips an event on a day the text did not name", async () => {
    const { replica, state } = await setup(false);
    const at = (day: number, hour: number) => {
      const date = new Date(NOW);
      date.setDate(date.getDate() + day);
      date.setHours(hour, 0, 0, 0);
      return date.getTime();
    };
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [call("createEvent", { title: "Dentist", start: at(3, 9), end: at(3, 10) })],
          }),
          reply({
            toolCalls: [call("createEvent", { title: "Dentist", start: at(6, 9), end: at(6, 10) }, "c2")],
          }),
          reply({ toolCalls: [call("finish", { summary: "Scheduled it." }, "c3")] }),
        ]),
        now: NOW,
      },
      "dentist appointment next tuesday",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.proposals[0].payload.start).toBe(at(6, 9));
  });

  it("skips a created time the text did not name", async () => {
    const { replica, state } = await setup(false);
    const at = (hour: number) => {
      const date = new Date(NOW);
      date.setDate(date.getDate() + 5);
      date.setHours(hour, 0, 0, 0);
      return date.getTime();
    };
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [call("createEvent", { title: "Study", start: at(9), end: at(10) })],
          }),
          reply({
            toolCalls: [call("createEvent", { title: "Study", start: at(4), end: at(5) }, "c2")],
          }),
          reply({
            toolCalls: [call("createEvent", { title: "Study", start: at(14), end: at(15) }, "c3")],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added both blocks." }, "c4")] }),
        ]),
        now: NOW,
      },
      "two study blocks monday at 9am and monday at 2pm",
    );

    expect(outcome.proposals).toHaveLength(2);
  });

  it("skips two events at the same time with near-identical titles", async () => {
    const { replica, state } = await setup(false);
    const at = (hour: number) => {
      const date = new Date(NOW);
      date.setDate(date.getDate() + 1);
      date.setHours(hour, 0, 0, 0);
      return date.getTime();
    };
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", { title: "Exam", start: at(9), end: at(10) }),
            ],
          }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                { title: "Exam 1", start: at(9), end: at(10) },
                "c2",
              ),
            ],
          }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                { title: "Exam", start: at(11), end: at(12) },
                "c3",
              ),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added the exams." }, "c4")] }),
        ]),
        now: NOW,
      },
      "three exams at 9am, 11am, and 2pm",
    );

    expect(outcome.proposals).toHaveLength(2);
  });

  it("nudges a finish that recorded nothing instead of accepting it", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({ toolCalls: [call("finish", { summary: "Nothing to do." })] }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                { title: "Study block", start: NOW + HOUR, end: NOW + 2 * HOUR },
                "c2",
              ),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added a study block." }, "c3")] }),
        ]),
        now: NOW,
      },
      "schedule study time for my exams",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.summary).toBe("Added a study block.");
  });

  it("keeps only one version of the same title in a run", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", {
                title: "Dentist appointment",
                start: NOW + HOUR,
                end: NOW + 2 * HOUR,
              }),
            ],
          }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                {
                  title: "Dentist appointment",
                  start: NOW + 2 * HOUR,
                  end: NOW + 3 * HOUR,
                },
                "c2",
              ),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Scheduled the dentist." }, "c3")] }),
        ]),
        now: NOW,
      },
      "dentist appointment",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.run.actions).toBe(1);
    expect(outcome.summary).toBe("Scheduled the dentist.");
  });

  it("retries a run that recorded nothing instead of ending on Nothing to do", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({ content: "Nothing to do." }),
          reply({
            toolCalls: [
              call("createEvent", {
                title: "Study block",
                start: NOW + HOUR,
                end: NOW + 2 * HOUR,
              }),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Added a study block." }, "c2")] }),
        ]),
        now: NOW,
      },
      "schedule study time for my exams",
    );

    expect(outcome.proposals).toHaveLength(1);
    expect(outcome.summary).toBe("Added a study block.");
  });

  it("cannot ask again after the person has answered once", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performQuickAdd(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({ toolCalls: [call("askUser", { question: "When?" })] }),
          reply({
            toolCalls: [
              call(
                "createEvent",
                { title: "Study", start: NOW + 9 * HOUR, end: NOW + 10 * HOUR },
                "c2",
              ),
            ],
          }),
          reply({ toolCalls: [call("finish", { summary: "Scheduled with a default." }, "c3")] }),
        ]),
        now: NOW,
      },
      "The user has answered a question you asked earlier.\nANSWER: evenings",
      "schedule study time",
      true,
    );

    expect(outcome.proposals.map((proposal) => proposal.kind)).toEqual(["create_event"]);
    expect(outcome.summary).toBe("Scheduled with a default.");
    expect(outcome.run.status).toBe("ok");
  });

  it("stops before the model when today's budget is spent", async () => {
    const { replica } = await setup(false);
    let called = false;
    const state: AgentState = {
      workspaceId: WORKSPACE,
      deviceId: "tempo-agent",
      dump: replica.dump(),
      usage: { day: localDay(NOW), tokens: 500 },
    };
    const outcome = await performRun(
      {
        config: config({ dailyTokenBudget: 500 }),
        replica,
        state,
        client: {
          model: "test-model",
          async complete() {
            called = true;
            return reply({ content: "no" });
          },
        },
        now: NOW,
      },
      { trigger: "on_demand" },
    );
    expect(called).toBe(false);
    expect(outcome.run.status).toBe("paused");
    expect(outcome.run.error).toMatch(/budget/);
    // A paused run still belongs in the journal, so the app can show it.
    expect((await replica.folder.listBatches("tempo-agent")).length).toBeGreaterThan(0);
    expect(replica.list("runLog")).toHaveLength(1);
  });

  it("drops a write when the target changed after the snapshot", async () => {
    const { replica } = await setup(false);
    const store = new ManagerStore(replica);
    const original = {
      id: "i-move",
      type: "event",
      title: "Calculus II",
      start: NOW,
      end: NOW + HOUR,
      createdAt: NOW,
      updatedAt: NOW,
      tagIds: [],
      reminders: [],
      order: 1,
    };
    replica.transact((tx) => tx.put("items", original as never));
    const baseline = new Map([[original.id, original.updatedAt]]);
    replica.transact((tx) =>
      tx.put("items", { ...original, title: "Calculus II (moved on phone)", updatedAt: NOW + 1 } as never),
    );

    const writer = createWriter({
      config: config(),
      store,
      now: NOW + 500,
      sourceKind: "quick_add",
      seen: new Set(),
      proposals: [],
      baseline,
    });
    const result = await writer({
      kind: "update_item",
      actionClass: "update_item_move",
      payload: { targetId: original.id, start: NOW + 2 * HOUR },
    } as ProposedAction);

    expect(result.applied).toBe(false);
    expect(store.getItem(original.id)?.title).toBe("Calculus II (moved on phone)");
    expect(store.items()).toHaveLength(1);
  });

  it("keeps quiet-hour additions for review but applies tomorrow's", async () => {
    const { replica } = await setup(false);
    const store = new ManagerStore(replica);
    const late = new Date(NOW);
    late.setHours(23, 0, 0, 0);
    const tomorrow = new Date(late);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const writer = createWriter({
      config: config({ quietHours: "22:00-08:00", learningMode: true }),
      store,
      now: late.getTime(),
      sourceKind: "quick_add",
      seen: new Set(),
      proposals: [],
    });

    const today = await writer({
      kind: "create_event",
      actionClass: "create_event_manual",
      payload: { title: "Late idea", start: late.getTime() + HOUR / 2, end: late.getTime() + HOUR },
      rationale: "A late addition",
      confidence: 0.95,
    } as ProposedAction);
    expect(today.applied).toBe(false);
    expect(store.items()).toHaveLength(0);

    const future = await writer({
      kind: "create_event",
      actionClass: "create_event_manual",
      payload: { title: "Morning plan", start: tomorrow.getTime(), end: tomorrow.getTime() + HOUR },
      rationale: "Already dated tomorrow",
      confidence: 0.95,
    } as ProposedAction);
    expect(future.applied).toBe(true);
    expect(store.items()).toHaveLength(1);
  });

  it("refuses a write when the manager was paused during the run", async () => {
    const { replica } = await setup(false);
    const store = new ManagerStore(replica);
    const writer = createWriter({
      config: config(),
      store,
      now: NOW,
      sourceKind: "quick_add",
      seen: new Set(),
      proposals: [],
      paused: async () => true,
    });

    const result = await writer({
      kind: "create_event",
      actionClass: "create_event_manual",
      payload: { title: "Should not land", start: NOW + HOUR, end: NOW + 2 * HOUR },
      rationale: "The person typed it.",
      confidence: 0.95,
    } as ProposedAction);

    expect(result).toMatchObject({ applied: false, recorded: false });
    expect(result.message).toMatch(/paused/i);
    expect(store.items()).toHaveLength(0);
  });

  it("finishes a paused run when the settings file was paused mid-run", async () => {
    const { root, replica, state } = await setup(false);
    const configPath = join(root, "agent.json");
    await saveSettings(configPath, { paused: true });
    const outcome = await performRun(
      {
        config: config({ configPath, paused: false }),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [
              call("createEvent", {
                title: "After pause",
                start: NOW + 9 * HOUR,
                end: NOW + 10 * HOUR,
                rationale: "The text names it.",
              }),
            ],
          }),
        ]),
        now: NOW,
      },
      { trigger: "on_demand", goal: "add it" },
    );

    expect(outcome.run.status).toBe("paused");
    expect(outcome.proposals).toHaveLength(0);
  });

  it("marks a successful run when the provider omits usage", async () => {
    const { replica, state } = await setup(false);
    const outcome = await performRun(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({ content: "Nothing to do.", tokensIn: 0, tokensOut: 0, usageReported: false }),
        ]),
        now: NOW,
      },
      { trigger: "on_demand" },
    );

    expect(outcome.run).toMatchObject({
      status: "ok",
      tokensIn: 0,
      tokensOut: 0,
      usageReported: false,
    });
  });

  it("keeps partial token usage and the provider error when a run fails", async () => {
    const { replica, state } = await setup(false);
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        if (calls === 1) {
          return reply({
            toolCalls: [
              call("createEvent", { title: "Flight", start: NOW + 9 * HOUR, end: NOW + 10 * HOUR }),
            ],
            tokensIn: 6000,
            tokensOut: 200,
          });
        }
        throw new Error("The model returned 429: rate limit exceeded");
      },
    };

    await expect(
      performRun(
        { config: config(), replica, state, client, now: NOW },
        { trigger: "on_demand", goal: "add the flight" },
      ),
    ).rejects.toThrow(/429/);

    const runs = replica.list("runLog") as unknown as Array<{
      status: string;
      tokensIn: number;
      tokensOut: number;
      error: string | null;
    }>;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "error", tokensIn: 6000, tokensOut: 200 });
    expect(runs[0].error).toContain("429");
    // The failed run still spent the budget, or the next run would overspend it.
    expect(state.usage?.tokens).toBe(6200);
  });

  it("keeps Ask usage when the answer call fails", async () => {
    const { replica, state } = await setup(false);
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        if (calls === 1) {
          return reply({
            toolCalls: [call("getItems", { from: NOW, to: NOW + 7 * 24 * HOUR })],
            tokensIn: 1200,
            tokensOut: 80,
          });
        }
        throw new Error("The model returned 400: tool_use_failed");
      },
    };

    await expect(
      performAsk(
        { config: config(), replica, state, client, now: NOW },
        "what is on my plate?",
      ),
    ).rejects.toThrow(/tool_use_failed/);

    const runs = replica.list("runLog") as unknown as Array<{
      status: string;
      tokensIn: number;
      tokensOut: number;
      error: string | null;
    }>;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "error", tokensIn: 1200, tokensOut: 80 });
    expect(state.askUsage?.tokens).toBe(1280);
  });

  it("runs Ask read-only and resolves the cited rows", async () => {
    const { replica, state } = await setup(false);

    const outcome = await performAsk(
      {
        config: config(),
        replica,
        state,
        client: scripted([
          reply({
            toolCalls: [call("createEvent", { title: "Nope", start: NOW, end: NOW + HOUR })],
          }),
          reply({ content: "You are free after 3.", toolCalls: [] }),
        ]),
        now: NOW,
      },
      "when am I free?",
    );

    expect(outcome.answer).toBe("You are free after 3.");
    expect(replica.list("items")).toHaveLength(0);
    expect(outcome.run.status).toBe("ok");
  });
});

describe("scheduling and configuration helpers", () => {
  it("picks the first sweep of the day, then mail", () => {
    const morning = new Date(2027, 2, 3, 7, 30).getTime();
    expect(scheduledTrigger(morning, {})).toBe("morning");
    const day = localDay(morning);
    expect(scheduledTrigger(morning, { [`${day}:morning`]: "1" })).toBe("mail_poll");
    const evening = new Date(2027, 2, 3, 18, 30).getTime();
    expect(scheduledTrigger(evening, { [`${day}:morning`]: "1" })).toBe("evening");
    expect(scheduledTrigger(new Date(2027, 2, 3, 14, 0).getTime(), {})).toBe("mail_poll");
  });

  it("reads quiet hours across midnight", () => {
    expect(isQuietHours(new Date(2027, 2, 3, 23, 0).getTime(), "22:00-08:00")).toBe(true);
    expect(isQuietHours(new Date(2027, 2, 3, 7, 59).getTime(), "22:00-08:00")).toBe(true);
    expect(isQuietHours(new Date(2027, 2, 3, 9, 0).getTime(), "22:00-08:00")).toBe(false);
    expect(isQuietHours(new Date(2027, 2, 3, 23, 0).getTime(), "08:00-22:00")).toBe(false);
  });

  it("parses the env file without executing it", () => {
    const env = parseEnvFile(
      [
        "# a comment",
        "TEMPO_AI_MODEL=some-model",
        'TEMPO_AI_API_KEY="secret"',
        "TEMPO_WATCH_LABELS=AI, Travel",
        "not a line",
      ].join("\n"),
    );
    expect(env.TEMPO_AI_MODEL).toBe("some-model");
    expect(env.TEMPO_AI_API_KEY).toBe("secret");
    expect(env.TEMPO_WATCH_LABELS).toBe("AI, Travel");
    expect(Object.keys(env)).toHaveLength(3);
  });
});
