import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskSyncFolder } from "../sync/diskFolder";
import { buildSnapshot, type MergeState } from "../sync/merge";
import { SyncReplica } from "../sync/replica";
import {
  emailActions,
  parseEmailCandidates,
  performEmailRun,
  prefilter,
  type MailMessage,
  type Mailbox,
  type MailboxFolder,
} from "../../../../tempo-agent/src/email";
import type { AgentConfig } from "../../../../tempo-agent/src/config";
import type { AgentState } from "../../../../tempo-agent/src/runtime";
import type { ModelClient, ModelReply } from "./model";

const WORKSPACE = "ws_email";
const NOW = new Date(2027, 2, 3, 9, 0, 0, 0).getTime();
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
    imap: { host: "imap.gmail.com", port: 993, user: "me@gmail.com", password: "app-password" },
    watchLabels: ["AI"],
    allowlistedSenders: [],
    dailyTokenBudget: 150_000,
    askDailyBudget: 30_000,
    maxWritesPerRun: 10,
    quietHours: "22:00-08:00",
    learningMode: false,
    paused: false,
    emailEnabled: true,
    ...patch,
  };
}

function message(uid: number, subject: string): MailMessage {
  return {
    folder: "AI",
    uid,
    messageId: `<msg-${uid}@example.test>`,
    from: "Travel <bookings@airline.test>",
    subject,
    date: NOW,
    snippet: "Your flight AA123 departs Tue Mar 4 at 6:40pm.",
  };
}

class FakeMailbox implements Mailbox {
  foldersMap = new Map<string, MailMessage[]>([["AI", []], ["Newsletter", []]]);
  uidValidity = 1;
  added: string[] = [];
  removed: string[] = [];
  archived: number[] = [];
  unarchived: string[] = [];

  async folders(): Promise<string[]> {
    return [...this.foldersMap.keys()];
  }

  async examine(folder: string): Promise<MailboxFolder> {
    return {
      uidValidity: this.uidValidity,
      uids: (this.foldersMap.get(folder) ?? []).map((row) => row.uid),
    };
  }

  async fetch(folder: string, uids: number[]): Promise<MailMessage[]> {
    return (this.foldersMap.get(folder) ?? []).filter((row) => uids.includes(row.uid));
  }

  async addLabel(folder: string, uid: number, labelFolder: string): Promise<void> {
    this.added.push(`${folder}:${uid}:${labelFolder}`);
  }

  async removeLabel(labelFolder: string, messageId: string): Promise<void> {
    this.removed.push(`${labelFolder}:${messageId}`);
  }

  async archive(_folder: string, uid: number): Promise<void> {
    this.archived.push(uid);
  }

  async unarchive(messageId: string): Promise<void> {
    this.unarchived.push(messageId);
  }

  async close(): Promise<void> {}
}

function reply(content: string): ModelReply {
  return { content, toolCalls: [], tokensIn: 30, tokensOut: 12, finishReason: "stop" };
}

function scripted(replies: ModelReply[]): ModelClient & { calls: number } {
  let index = 0;
  return {
    model: "test-model",
    calls: 0,
    async complete() {
      this.calls += 1;
      return replies[index++] ?? reply('{"proposals":[]}');
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tempo-agent-mail-"));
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
  const state: AgentState = {
    workspaceId: WORKSPACE,
    deviceId: "tempo-agent",
    dump: replica.dump(),
  };
  return { replica, state };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("email prefilter and parsing", () => {
  it("drops automated senders, newsletters and calendar invites", () => {
    expect(prefilter({ ...message(1, "Receipt"), from: "no-reply@shop.test" })).toBe("automated sender");
    expect(prefilter(message(1, "Weekly newsletter"))).toBe("newsletter or calendar invite");
    expect(prefilter(message(1, "Invitation: Sprint review"))).toBe(
      "newsletter or calendar invite",
    );
    expect(prefilter(message(1, "Your flight"))).toBeNull();
  });

  it("reads fenced JSON and rejects garbage", () => {
    const rows = parseEmailCandidates(
      'Here you go:\n```json\n{"proposals":[{"messageId":"m1","kind":"create_event","title":"Flight","start":123}]}\n```',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ messageId: "m1", kind: "create_event", title: "Flight" });
    expect(() => parseEmailCandidates("no json here")).toThrow(/JSON/);
    expect(() => parseEmailCandidates('{"proposals": "nope"}')).toThrow(/proposals/);
  });

  it("matches the sender address, not a display name", () => {
    const spoof = { ...message(1, "Sale"), from: '"deals@shop.test" <attacker@example.test>' };
    const actions = emailActions(
      [{ messageId: spoof.messageId, kind: "archive_email" }],
      [spoof],
      { allowlisted: ["deals@shop.test"], now: NOW },
    );
    expect(actions[0].actionClass).toBe("archive_email_from_email");
  });

  it("uses a real reason when the extractor's rationale is blank", () => {
    const mail = message(1, "Your flight");
    const actions = emailActions(
      [
        {
          messageId: mail.messageId,
          kind: "create_event",
          title: "Flight AA123",
          start: NOW + 24 * 3_600_000,
          end: NOW + 27 * 3_600_000,
          confidence: 0.95,
          rationale: "   ",
        },
      ],
      [mail],
      { allowlisted: [], now: NOW },
    );
    expect(actions[0].rationale).toBe("The message states a date and time for this event.");
  });

  it("marks only allowlisted archive proposals as allowlisted", () => {
    const mail = { ...message(1, "Sale"), from: "Deals <deals@shop.test>" };
    const actions = emailActions(
      [{ messageId: mail.messageId, kind: "archive_email" }],
      [mail],
      { allowlisted: ["deals@shop.test"], now: NOW },
    );
    expect(actions[0].actionClass).toBe("archive_email_from_email_allowlisted");
    const human = emailActions(
      [{ messageId: mail.messageId, kind: "archive_email" }],
      [{ ...mail, from: "Sam <sam@example.test>" }],
      { allowlisted: ["deals@shop.test"], now: NOW },
    );
    expect(human[0].actionClass).toBe("archive_email_from_email");
  });
});

describe("the mail poll", () => {
  it("baselines once, proposes an explicit flight once, then stays quiet", async () => {
    const { replica, state } = await setup();
    const mailbox = new FakeMailbox();
    const client = scripted([
      reply(
        JSON.stringify({
          proposals: [
            {
              messageId: "<msg-2@example.test>",
              kind: "create_event",
              title: "Flight AA123",
              start: NOW + 24 * 3_600_000,
              end: NOW + 27 * 3_600_000,
              confidence: 0.95,
              rationale: "Boarding 6:40pm from your confirmation.",
            },
          ],
        }),
      ),
    ]);

    const first = await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW,
    });
    expect(first.proposals).toHaveLength(0);
    expect(state.email?.cursors.AI.lastUid).toBe(0);
    expect(client.calls).toBe(0);

    mailbox.foldersMap.get("AI")!.push(message(2, "Your flight AA123"));
    const second = await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW,
    });
    expect(second.proposals).toHaveLength(1);
    expect(second.proposals[0]).toMatchObject({
      status: "pending",
      kind: "create_event",
      sourceKind: "email",
      sourceRef: "<msg-2@example.test>",
    });
    expect(state.email?.cursors.AI.lastUid).toBe(2);
    expect(state.email?.ledger["<msg-2@example.test>"]?.decision).toBe("proposed");
    expect(state.usage?.tokens).toBe(42);

    const third = await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW,
    });
    expect(third.proposals).toHaveLength(0);
    expect(client.calls).toBe(1);
  });

  it("gives the mail extractor a calendar and a default for a missing time", async () => {
    const { replica, state } = await setup();
    const mailbox = new FakeMailbox();
    let system = "";
    const client: ModelClient = {
      model: "test-model",
      async complete(messages) {
        system = messages[0]?.content ?? "";
        return reply('{"proposals":[]}');
      },
    };

    // The first poll only baselines the folder, exactly as a fresh install does.
    await performEmailRun({ config: config(), replica, state, client, mailbox, now: NOW });
    mailbox.foldersMap.get("AI")!.push(message(2, "Dentist appointment"));
    await performEmailRun({ config: config(), replica, state, client, mailbox, now: NOW });

    expect(system).toContain("CALENDAR:");
    expect(system).toContain("first free hour that day");
    expect(system).toContain("never ask for a time you can default");
    expect(system).toContain("Known calendar for the next seven days");
  });

  it("keeps the completion's tokens when parsing the answer fails", async () => {
    const { replica, state } = await setup();
    const mailbox = new FakeMailbox();
    mailbox.foldersMap.get("AI")!.push(message(1, "Your flight"));
    await performEmailRun({
      config: config(),
      replica,
      state,
      client: scripted([]),
      mailbox,
      now: NOW,
    });
    mailbox.foldersMap.get("AI")!.push(message(2, "Your flight"));

    await expect(
      performEmailRun({
        config: config(),
        replica,
        state,
        client: scripted([reply("not json")]),
        mailbox,
        now: NOW + 1000,
      }),
    ).rejects.toThrow(/JSON/);

    const runs = replica.list("runLog") as unknown as Array<{
      status: string;
      tokensIn: number;
      tokensOut: number;
      error: string | null;
    }>;
    const failed = runs.find((run) => run.status === "error");
    expect(failed).toMatchObject({ status: "error", tokensIn: 30, tokensOut: 12 });
    expect(failed?.error).toMatch(/JSON/);
    expect(state.usage?.tokens).toBe(42);
  });

  it("re-baselines when the server changes uidValidity", async () => {
    const { replica, state } = await setup();
    const mailbox = new FakeMailbox();
    mailbox.foldersMap.get("AI")!.push(message(1, "Older mail"));
    const client = scripted([]);
    await performEmailRun({ config: config(), replica, state, client, mailbox, now: NOW });

    mailbox.uidValidity = 9;
    mailbox.foldersMap.get("AI")!.push(message(7, "After the reset"));
    const outcome = await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW + 1000,
    });
    expect(outcome.proposals).toHaveLength(0);
    expect(state.email?.cursors.AI).toMatchObject({ uidValidity: 9, lastUid: 7 });
    expect(client.calls).toBe(0);
  });

  it("carries out an accepted label on the next poll, and undoes it", async () => {
    const { replica, state } = await setup();
    const mailbox = new FakeMailbox();
    mailbox.uidValidity = 3;
    const client = scripted([
      reply(
        JSON.stringify({
          proposals: [
            {
              messageId: "<msg-4@example.test>",
              kind: "label_email",
              title: "Sale ends tonight",
              label: "Newsletter",
              confidence: 0.8,
              rationale: "Looks like a newsletter you file.",
            },
          ],
        }),
      ),
    ]);
    await performEmailRun({ config: config(), replica, state, client, mailbox, now: NOW });
    mailbox.foldersMap.get("AI")!.push(message(4, "Sale ends tonight"));
    await performEmailRun({ config: config(), replica, state, client, mailbox, now: NOW });

    const proposal = (replica.list("proposals") as Array<{ id: string }>)[0];
    replica.transact((tx) =>
      tx.put("proposals", { ...proposal, status: "accepted" } as never),
    );
    await replica.flush();

    await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW + 1000,
    });
    expect(mailbox.added).toEqual(["AI:4:Newsletter"]);
    expect(replica.get("proposals", proposal.id)).toMatchObject({
      status: "accepted",
      applied: { label: "Newsletter" },
    });

    replica.transact((tx) =>
      tx.put("proposals", { ...proposal, status: "undone", applied: { label: "Newsletter" } } as never),
    );
    await replica.flush();
    await performEmailRun({
      config: config(),
      replica,
      state,
      client,
      mailbox,
      now: NOW + 2000,
    });
    expect(mailbox.removed).toEqual(["Newsletter:<msg-4@example.test>"]);
    expect(replica.get("proposals", proposal.id)).toMatchObject({ applied: null });
  });
});
