import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readFile as readText } from "node:fs/promises";
import { DiskSyncFolder } from "../../Tempo/src/lib/sync/diskFolder";
import { parseWorkspace } from "../../Tempo/src/lib/sync/merge";
import { SyncReplica, type ReplicaDump } from "../../Tempo/src/lib/sync/replica";

/**
 * The agent's durable bits: the replica cache (which is reconstructible from
 * the folder) plus bookkeeping that cannot live in the journal — token usage,
 * the mailbox cursor and ledger, and the last scheduled trigger it ran.
 */

export interface UsageState {
  day: string;
  tokens: number;
}

export interface EmailCursor {
  folder: string;
  uidValidity: number;
  lastUid: number;
  updatedAt: number;
}

export interface EmailLedgerEntry {
  messageId: string;
  folder: string;
  decision: "ignored_prefilter" | "no_proposal" | "proposed" | "applied" | "error";
  proposalId: string | null;
  processedAt: number;
  /** The IMAP uid, so an approval can be carried out on a later poll. */
  uid?: number;
}

export interface EmailState {
  cursors: Record<string, EmailCursor>;
  ledger: Record<string, EmailLedgerEntry>;
}

export interface AgentState {
  workspaceId: string;
  deviceId: string;
  dump: ReplicaDump;
  usage?: UsageState;
  askUsage?: UsageState;
  email?: EmailState;
  lastTriggers?: Record<string, string>;
  /** Set on the first learning-mode run; the window runs 21 days from here. */
  learningStartedAt?: number;
}

export const LEARNING_WINDOW_DAYS = 21;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The learning window is a starting period, not a permanent bypass. Once it
 * ends, only earned trust can auto-apply; a run with no state still uses the
 * configured flag so CLI one-offs keep working.
 */
export function learningModeActive(
  enabled: boolean,
  state: AgentState | null,
  now: number,
): boolean {
  if (!enabled) return false;
  if (!state) return true;
  if (state.learningStartedAt == null) {
    state.learningStartedAt = now;
    return true;
  }
  return now - state.learningStartedAt < LEARNING_WINDOW_DAYS * DAY_MS;
}

export async function readAgentState(path: string): Promise<AgentState | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as AgentState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Could not read the agent state at ${path}: ${(error as Error).message}`);
  }
}

export async function writeAgentState(path: string, state: AgentState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
}

export interface OpenReplicaOptions {
  folder: string;
  device: string;
  statePath: string;
  replaceFromSync?: boolean;
  now?: number;
}

export interface OpenReplicaResult {
  replica: SyncReplica;
  workspaceId: string;
  folderPath: string;
  state: AgentState | null;
}

/**
 * Rebuild the replica from the folder. The state file is a cache; a missing or
 * stale one is adopted from this device's own snapshot and batches. A folder
 * that lost written batches refuses instead of leaving a permanent gap.
 */
export async function openReplica(options: OpenReplicaOptions): Promise<OpenReplicaResult> {
  const folder = new DiskSyncFolder(options.folder, { localDeviceId: options.device });
  const workspaceText = await folder.readWorkspace();
  if (workspaceText === null) {
    throw new Error(
      `No workspace.json in ${options.folder}. Choose this folder in Tempo → Settings → Sync first.`,
    );
  }
  const workspace = parseWorkspace(workspaceText);

  const ownBatches = await folder.listBatches(options.device);
  const folderSeq = ownBatches.length > 0 ? Math.max(...ownBatches) : 0;
  const present = new Set(ownBatches);
  const missing: number[] = [];
  for (let seq = 1; seq <= folderSeq; seq += 1) {
    if (!present.has(seq)) missing.push(seq);
  }
  if (missing.length > 0) {
    throw new Error(
      `The agent's journal is missing batch ${missing.join(", ")}; every peer would wait behind it. ` +
        `Delete devices/${options.device} from the sync folder and re-run.`,
    );
  }

  const stored = await readAgentState(options.statePath);
  const previous =
    stored && stored.workspaceId === workspace.workspaceId && stored.deviceId === options.device
      ? stored
      : null;
  if (previous && previous.dump.seq > folderSeq) {
    throw new Error(
      `${options.statePath} records batch ${previous.dump.seq}, but the folder only has ${folderSeq}. ` +
        `The agent's journal lost history; delete devices/${options.device} from the sync folder ` +
        "or restore the state file.",
    );
  }

  let replica: SyncReplica;
  if (previous && previous.dump.seq === folderSeq) {
    replica = SyncReplica.restore(folder, options.device, workspace.workspaceId, previous.dump, {
      clock: options.now ?? Date.now(),
      allowBootstrap: options.replaceFromSync,
    });
  } else {
    replica = new SyncReplica(folder, options.device, workspace.workspaceId, {
      clock: options.now ?? Date.now(),
      allowBootstrap: options.replaceFromSync,
    });
    await replica.adoptOwnHistory();
  }
  await replica.pull();
  return { replica, workspaceId: workspace.workspaceId, folderPath: options.folder, state: previous };
}

export async function readWorkspaceId(folder: string): Promise<string | null> {
  try {
    const text = await readText(`${folder}/workspace.json`, "utf8");
    return parseWorkspace(text).workspaceId;
  } catch {
    return null;
  }
}
