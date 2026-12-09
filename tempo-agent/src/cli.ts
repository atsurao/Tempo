#!/usr/bin/env node
/**
 * tempo-agent — the headless half of Tempo's manager.
 *
 * It is an ordinary sync peer: it reads the folder the app already writes,
 * rebuilds its view from the journal, and writes normal `tempo-sync-batch`
 * files under `devices/<device>/`. Nothing here merges anything itself; the
 * rules live in `Tempo/src/lib/sync/merge.ts`, the same module the app runs.
 *
 * Commands: info, put, run, quick-add, ask, undo, status, config, install,
 * uninstall. The app calls quick-add and ask through one small Tauri command;
 * launchd calls run.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { SyncReplica } from "../../Tempo/src/lib/sync/replica";
import {
  isValidSyncDeviceId,
  SYNCED_TABLES,
  type SyncRow,
  type SyncTable,
} from "../../Tempo/src/lib/sync/types";
import {
  createClient,
  isConfigured,
  isQuietHours,
  loadConfig,
  type AgentConfig,
} from "./config";
import { AGENT_LABEL, installed, install, kickstart, launchAgentPath, loaded, uninstall } from "./launchd";
import { acquireLock } from "./lock";
import {
  markTrigger,
  performAsk,
  performQuickAdd,
  performRun,
  scheduledTrigger,
} from "./manager";
import { performEmailRun } from "./email";
import { openImapMailbox } from "./imapMailbox";
import { notify } from "./notify";
import { openReplica, writeAgentState, type AgentState } from "./runtime";
import { ManagerStore } from "./store";

const DEFAULT_DEVICE = "tempo-agent";

type Command =
  | "info"
  | "put"
  | "run"
  | "quick-add"
  | "ask"
  | "undo"
  | "status"
  | "config"
  | "install"
  | "uninstall"
  | "kickstart"
  | "help";

interface Options {
  command: Command;
  folder: string | null;
  device: string;
  state: string | null;
  configPath: string | null;
  table: SyncTable | null;
  row: string | null;
  text: string | null;
  /** The person's own line, kept on the card instead of the internal prompt. */
  excerpt: string | null;
  /** The request already had its one clarification; do not ask again. */
  answered: boolean;
  id: string | null;
  trigger: string | null;
  replaceFromSync: boolean;
}

function usage(): string {
  return [
    "tempo-agent — Tempo's headless manager and sync peer",
    "",
    "  tempo-agent run --trigger morning|evening|scheduled|mail_poll",
    "  tempo-agent quick-add --text \"lunch with sam thursday 1pm\" [--excerpt \"lunch with sam\"]",
    "  tempo-agent ask --text \"when am I free for 90 minutes this week\"",
    "  tempo-agent undo --id <proposal id>",
    "  tempo-agent status",
    "  tempo-agent config",
    "  tempo-agent install | uninstall | kickstart",
    "  tempo-agent info",
    "  tempo-agent put --table items --row <file.json>",
    "",
    "Options",
    "  --folder   the sync folder chosen in Tempo → Settings → Sync",
    "  --device   this replica's device id (default tempo-agent)",
    "  --excerpt  the person's own line, shown on the card",
    "  --answered the request already had its one clarification; do not ask again",
    "  --state    replica state file (default ~/.tempo-agent/<device>.json)",
    "  --config   manager settings JSON (default ~/.config/tempo/agent.json)",
    "  --replace-from-sync  accept a compacted peer's snapshot even with local history",
  ].join("\n");
}

const VALUE_FLAGS = new Set([
  "--folder",
  "--device",
  "--state",
  "--config",
  "--table",
  "--row",
  "--text",
  "--excerpt",
  "--id",
  "--trigger",
]);

function parseArgs(argv: string[]): Options {
  const raw = argv[0];
  if (!raw || raw === "help" || raw === "--help" || raw === "-h") {
    return {
      command: "help",
      folder: null,
      device: DEFAULT_DEVICE,
      state: null,
      configPath: null,
      table: null,
      row: null,
      text: null,
      excerpt: null,
      answered: false,
      id: null,
      trigger: null,
      replaceFromSync: false,
    };
  }
  const command = raw as Command;
  const known: Command[] = [
    "info",
    "put",
    "run",
    "quick-add",
    "ask",
    "undo",
    "status",
    "config",
    "install",
    "uninstall",
    "kickstart",
  ];
  if (!known.includes(command)) {
    throw new Error(`Unknown command "${command}".\n\n${usage()}`);
  }

  const options: Options = {
    command,
    folder: null,
    device: DEFAULT_DEVICE,
    state: null,
    configPath: null,
    table: null,
    row: null,
    text: null,
    excerpt: null,
    answered: false,
    id: null,
    trigger: null,
    replaceFromSync: false,
  };

  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--replace-from-sync") {
      options.replaceFromSync = true;
      continue;
    }
    if (flag === "--answered") {
      options.answered = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new Error(`Unknown option "${flag}".`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value.`);
    index += 1;
    switch (flag) {
      case "--folder":
        options.folder = value;
        break;
      case "--device":
        options.device = value;
        break;
      case "--state":
        options.state = value;
        break;
      case "--config":
        options.configPath = value;
        break;
      case "--table":
        options.table = value as SyncTable;
        break;
      case "--row":
        options.row = value;
        break;
      case "--text":
        options.text = value;
        break;
      case "--excerpt":
        options.excerpt = value;
        break;
      case "--id":
        options.id = value;
        break;
      case "--trigger":
        options.trigger = value;
        break;
      default:
        break;
    }
  }

  if (!isValidSyncDeviceId(options.device)) {
    throw new Error(`"${options.device}" is not a valid device id.`);
  }
  if (command === "put") {
    if (!options.table) throw new Error("--table is required for put.");
    if (!(SYNCED_TABLES as readonly string[]).includes(options.table)) {
      throw new Error(`"${options.table}" is not a synced table. One of: ${SYNCED_TABLES.join(", ")}.`);
    }
    if (!options.row) throw new Error("--row is required for put.");
  }
  if ((command === "quick-add" || command === "ask") && !options.text?.trim()) {
    throw new Error("--text is required.");
  }
  if (command === "undo" && !options.id) throw new Error("--id is required.");
  if (command === "run" && options.trigger && !["morning", "evening", "scheduled", "mail_poll"].includes(options.trigger)) {
    throw new Error(`Unknown trigger "${options.trigger}".`);
  }
  return options;
}

function stateOf(
  previous: AgentState | null,
  replica: SyncReplica,
  workspaceId: string,
  device: string,
): AgentState {
  return {
    ...(previous ?? { workspaceId, deviceId: device }),
    workspaceId,
    deviceId: device,
    dump: replica.dump(),
  };
}

async function loadOptions(options: Options): Promise<AgentConfig> {
  return loadConfig({
    folder: options.folder,
    device: options.device,
    state: options.state ?? undefined,
    configPath: options.configPath ?? undefined,
  });
}

interface Open {
  config: AgentConfig;
  replica: SyncReplica;
  state: AgentState | null;
  folderPath: string;
  workspaceId: string;
}

async function open(options: Options): Promise<Open> {
  const config = await loadOptions(options);
  if (!config.folder) {
    throw new Error(
      `No sync folder is configured. Pass --folder, or choose one in Tempo → Settings → Sync and set TEMPO_FOLDER in ${config.envPath}.`,
    );
  }
  const opened = await openReplica({
    folder: config.folder,
    device: config.device,
    statePath: config.statePath,
    replaceFromSync: options.replaceFromSync,
  });
  return {
    config,
    replica: opened.replica,
    state: opened.state,
    folderPath: opened.folderPath,
    workspaceId: opened.workspaceId,
  };
}

async function save(opened: Open): Promise<void> {
  await writeAgentState(
    opened.config.statePath,
    stateOf(opened.state, opened.replica, opened.workspaceId, opened.config.device),
  );
}

/**
 * A failed run still spent tokens and advanced mail cursors. Persist that
 * bookkeeping before the error leaves the process, otherwise the next run
 * starts from stale budget and mailbox positions.
 */
async function saveProgress(
  opened: Open,
  state: AgentState,
  config: AgentConfig,
): Promise<void> {
  opened.state = stateOf(state, opened.replica, opened.workspaceId, config.device);
  await save({ ...opened, config }).catch(() => undefined);
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function runInfo(options: Options): Promise<void> {
  const agent = await open(options);
  const tables: Record<string, number> = {};
  for (const table of SYNCED_TABLES) {
    const count = agent.replica.list(table).length;
    if (count > 0) tables[table] = count;
  }
  print({
    folder: agent.folderPath,
    workspaceId: agent.workspaceId,
    device: agent.config.device,
    devices: await agent.replica.folder.listDevices(),
    nextSeq: agent.replica.seq + 1,
    tables,
  });
}

async function runPut(options: Options): Promise<void> {
  const agent = await open(options);
  const text = await readFile(resolve(options.row ?? ""), "utf8");
  let row: SyncRow;
  try {
    row = JSON.parse(text) as SyncRow;
  } catch {
    throw new Error(`The row file is not valid JSON: ${options.row}`);
  }
  if (typeof row.id !== "string" || row.id === "") {
    throw new Error("The row file needs a string id.");
  }
  const batch = agent.replica.put(options.table as SyncTable, row);
  if (!batch) throw new Error("That row is identical to the one already synced.");
  await agent.replica.flush();
  await save(agent);
  print({
    folder: agent.folderPath,
    device: agent.config.device,
    seq: batch.seq,
    ops: batch.ops.length,
    table: options.table,
    id: row.id,
    state: agent.config.statePath,
  });
}

function notificationsAllowed(config: AgentConfig, now: number): boolean {
  return !isQuietHours(now, config.quietHours) && process.env.TEMPO_NO_NOTIFY !== "1";
}

async function runManagerCommand(options: Options, config: AgentConfig): Promise<void> {
  const now = Date.now();
  let trigger = (options.trigger ?? "scheduled") as "morning" | "evening" | "scheduled" | "mail_poll";

  const lock = await acquireLock(config.lockPath, now);
  try {
    const opened = await open(options);
    const state: AgentState = opened.state ?? {
      workspaceId: opened.workspaceId,
      deviceId: config.device,
      dump: opened.replica.dump(),
    };
    if (trigger === "scheduled") {
      trigger = scheduledTrigger(now, state?.lastTriggers) as typeof trigger;
    }

    if (trigger === "mail_poll" && (!config.emailEnabled || config.watchLabels.length === 0)) {
      // Nothing to poll and no reason to spend a model call.
      print({ skipped: "no watched email labels", trigger });
      return;
    }

    if (!isConfigured(config)) {
      const store = new ManagerStore(opened.replica);
      const run = store.startRun(trigger as never, "");
      store.finishRun(run.id, { status: "paused", error: "The manager has no model configured." });
      await opened.replica.flush();
      opened.state = stateOf(state, opened.replica, opened.workspaceId, config.device);
      await save({ ...opened, config });
      print({
        status: "not-configured",
        message:
          `Set TEMPO_AI_BASE_URL, TEMPO_AI_MODEL and TEMPO_AI_API_KEY in ${config.envPath} ` +
          "(or add them to the tempo-agent Keychain entry), then run again.",
      });
      return;
    }

    const client = createClient(config);
    const outcome = await (
      trigger === "mail_poll"
        ? (async () => {
            const mailbox = await openImapMailbox(config);
            try {
              return await performEmailRun({
                config,
                replica: opened.replica,
                state,
                client,
                mailbox,
                now,
              });
            } finally {
              await mailbox.close();
            }
          })()
        : performRun(
            { config, replica: opened.replica, state, client, now },
            { trigger: trigger as never, sourceKind: "schedule_audit" },
          )
    ).catch(async (error: unknown) => {
      await saveProgress(opened, state, config);
      throw error;
    });
    if (trigger === "morning" || trigger === "evening") markTrigger(state, trigger as never, now);
    opened.state = stateOf(state, opened.replica, opened.workspaceId, config.device);
    await save({ ...opened, config });

    if (outcome.proposals.length > 0 && notificationsAllowed(config, now)) {
      const pending = outcome.proposals.filter((p) => p.status === "pending").length;
      const first = outcome.proposals[0];
      const rawTitle = first.applied?.title ?? first.payload.title;
      const lead = typeof rawTitle === "string" && rawTitle.trim() ? `: ${rawTitle.trim()}` : "";
      const count = `${outcome.proposals.length} change${outcome.proposals.length === 1 ? "" : "s"}${lead}`;
      notify(
        "Tempo manager",
        pending > 0
          ? `${count}, ${pending} waiting. Open Tempo → Manager to review.`
          : `${count} filed. Open Tempo → Manager to see it or undo it.`,
      );
    }

    print({
      run: outcome.run,
      summary: outcome.summary,
      proposals: outcome.proposals.map((proposal) => ({
        id: proposal.id,
        kind: proposal.kind,
        status: proposal.status,
        rationale: proposal.rationale,
        applied: proposal.applied,
      })),
    });
  } finally {
    await lock.release();
  }
}

async function runQuickAdd(options: Options): Promise<void> {
  const config = await loadOptions(options);
  if (!isConfigured(config)) {
    print({
      status: "not-configured",
      message: `Set TEMPO_AI_BASE_URL, TEMPO_AI_MODEL and TEMPO_AI_API_KEY in ${config.envPath} first.`,
    });
    return;
  }
  const lock = await acquireLock(config.lockPath);
  try {
    const opened = await open(options);
    const state: AgentState = opened.state ?? {
      workspaceId: opened.workspaceId,
      deviceId: config.device,
      dump: opened.replica.dump(),
    };
    const outcome = await performQuickAdd(
      { config, replica: opened.replica, state, client: createClient(config) },
      options.text as string,
      options.excerpt,
      options.answered,
    ).catch(async (error: unknown) => {
      await saveProgress(opened, state, config);
      throw error;
    });
    opened.state = stateOf(state, opened.replica, opened.workspaceId, config.device);
    await save({ ...opened, config });
    print({
      status: "ok",
      run: outcome.run,
      summary: outcome.summary,
      proposals: outcome.proposals.map((proposal) => ({
        id: proposal.id,
        kind: proposal.kind,
        status: proposal.status,
        rationale: proposal.rationale,
        applied: proposal.applied,
      })),
    });
  } finally {
    await lock.release();
  }
}

async function runAsk(options: Options): Promise<void> {
  const config = await loadOptions(options);
  if (!isConfigured(config)) {
    print({
      status: "not-configured",
      message: `Set TEMPO_AI_BASE_URL, TEMPO_AI_MODEL and TEMPO_AI_API_KEY in ${config.envPath} first.`,
    });
    return;
  }
  const lock = await acquireLock(config.lockPath);
  try {
    const opened = await open(options);
    const state: AgentState = opened.state ?? {
      workspaceId: opened.workspaceId,
      deviceId: config.device,
      dump: opened.replica.dump(),
    };
    const outcome = await performAsk(
      { config, replica: opened.replica, state, client: createClient(config) },
      options.text as string,
    ).catch(async (error: unknown) => {
      await saveProgress(opened, state, config);
      throw error;
    });
    opened.state = stateOf(state, opened.replica, opened.workspaceId, config.device);
    await save({ ...opened, config });
    print({
      status: outcome.run.status,
      answer: outcome.answer,
      citations: outcome.citations.map((item) => ({
        id: item.id,
        title: item.title,
        type: item.type,
        start: item.start ?? null,
        dueAt: item.dueAt ?? null,
      })),
      run: outcome.run,
    });
  } finally {
    await lock.release();
  }
}

async function runUndo(options: Options): Promise<void> {
  const lock = await acquireLock((await loadOptions(options)).lockPath);
  try {
    const opened = await open(options);
    const store = new ManagerStore(opened.replica);
    const existing = store.getProposal(options.id as string);
    const proposal =
      existing?.kind === "label_email" || existing?.kind === "archive_email"
        ? store.requestEmailUndo(existing.id)
        : store.undoProposal(options.id as string);
    await opened.replica.flush();
    opened.state = stateOf(opened.state, opened.replica, opened.workspaceId, opened.config.device);
    await save({ ...opened, config: opened.config });
    print({
      status: "undone",
      proposal: { id: proposal.id, kind: proposal.kind, status: proposal.status },
    });
  } finally {
    await lock.release();
  }
}

async function runStatus(options: Options): Promise<void> {
  const config = await loadOptions(options);
  const result: Record<string, unknown> = {
    configured: isConfigured(config),
    folder: config.folder,
    paused: config.paused,
    learningMode: config.learningMode,
    watchLabels: config.watchLabels,
    emailEnabled: config.emailEnabled,
    model: config.model,
    baseUrl: config.baseUrl,
    paths: {
      config: config.configPath,
      env: config.envPath,
      state: config.statePath,
      plist: launchAgentPath(),
    },
    launchd: {
      label: AGENT_LABEL,
      installed: process.platform === "darwin" ? await installed() : false,
      loaded: process.platform === "darwin" ? await loaded() : false,
    },
  };
  if (config.folder) {
    try {
      const opened = await open(options);
      const store = new ManagerStore(opened.replica);
      result.lastRuns = store.runs(3);
      result.device = config.device;
      result.workspaceId = opened.workspaceId;
    } catch (error) {
      result.error = (error as Error).message;
    }
  }
  print(result);
}

async function runConfig(options: Options): Promise<void> {
  const config = await loadOptions(options);
  print({
    configured: isConfigured(config),
    folder: config.folder,
    model: config.model,
    baseUrl: config.baseUrl,
    watchLabels: config.watchLabels,
    allowlistedSenders: config.allowlistedSenders,
    dailyTokenBudget: config.dailyTokenBudget,
    askDailyBudget: config.askDailyBudget,
    maxWritesPerRun: config.maxWritesPerRun,
    quietHours: config.quietHours,
    learningMode: config.learningMode,
    paused: config.paused,
    emailEnabled: config.emailEnabled,
    email: { host: config.imap.host, port: config.imap.port, user: config.imap.user },
    paths: {
      config: config.configPath,
      env: config.envPath,
      state: config.statePath,
      lock: config.lockPath,
    },
  });
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "help") {
    console.log(usage());
    return;
  }
  if (options.command === "info") return runInfo(options);
  if (options.command === "put") return runPut(options);
  if (options.command === "quick-add") return runQuickAdd(options);
  if (options.command === "ask") return runAsk(options);
  if (options.command === "undo") return runUndo(options);
  if (options.command === "status") return runStatus(options);
  if (options.command === "config") return runConfig(options);
  if (options.command === "install") {
    const result = await install();
    print({ status: result.loaded ? "installed" : "written-not-loaded", ...result });
    return;
  }
  if (options.command === "uninstall") {
    await uninstall();
    print({ status: "uninstalled" });
    return;
  }
  if (options.command === "kickstart") {
    print(await kickstart());
    return;
  }
  if (options.command === "run") {
    const config = await loadOptions(options);
    return runManagerCommand(options, config);
  }
  console.log(usage());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
