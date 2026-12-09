import { uid } from "../lib/id";
import { planProposalWrite } from "../lib/manager/apply";
import { ManagerError, ManagerPlanError } from "../lib/manager/errors";
import { preferenceCandidates, newPreferenceRows } from "../lib/manager/learn";
import { initialTrust, nextTrust, type TrustOutcome } from "../lib/manager/trust";
import type {
  Preference,
  PreferenceDomain,
  PreferenceStatus,
  Proposal,
  ProposalKind,
  ProposalPayload,
  ProposalStatus,
  RunLog,
  RunStatus,
  RunTrigger,
  SourceKind,
  TrustLevel,
  TrustRow,
} from "../lib/manager/types";
import { db, syncedTransaction, type SyncTx } from "./db";

/**
 * The manager's write paths. A proposal and the item it changes are committed
 * in one transaction, so a crash cannot leave applied work with no audit row,
 * and undo always has the exact prior state to put back.
 */

export { ManagerError };

export interface NewProposal {
  kind: ProposalKind;
  actionClass: string;
  payload: ProposalPayload;
  rationale: string;
  confidence: number;
  sourceKind?: SourceKind;
  sourceRef?: string | null;
  sourceExcerpt?: string | null;
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export async function createProposal(input: NewProposal): Promise<Proposal> {
  const proposal: Proposal = {
    id: uid("p"),
    kind: input.kind,
    actionClass: input.actionClass,
    payload: input.payload,
    applied: null,
    rationale: input.rationale,
    confidence: clampConfidence(input.confidence),
    sourceKind: input.sourceKind ?? "manual",
    sourceRef: input.sourceRef ?? null,
    sourceExcerpt: input.sourceExcerpt ?? null,
    status: "pending",
    undoPayload: null,
    createdAt: Date.now(),
    decidedAt: null,
  };
  await syncedTransaction([db.proposals], async (tx) => {
    await tx.put("proposals", proposal);
  });
  return proposal;
}

export async function getProposal(id: string): Promise<Proposal | null> {
  return (await db.proposals.get(id)) ?? null;
}

export async function listProposals(status?: ProposalStatus): Promise<Proposal[]> {
  const rows = status
    ? await db.proposals.where("status").equals(status).toArray()
    : await db.proposals.toArray();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export interface ApplyOptions {
  status: "auto_applied" | "accepted";
  /** The user's edits, merged over the intent before writing. */
  edits?: ProposalPayload;
  /** Trust evidence to record in the same transaction as the write. */
  outcome?: TrustOutcome;
}

async function writeTrust(tx: SyncTx, actionClass: string, outcome: TrustOutcome): Promise<void> {
  const previous = await db.trust.get(actionClass);
  const next = nextTrust(previous, actionClass, outcome, Date.now());
  await tx.put("trust", next);
}

/**
 * Apply a pending proposal. The proposal keeps its original `payload` (the
 * intent) and gains `applied` (what actually happened) — that pair is what
 * preference learning diffs. The status records *how* it was allowed.
 */
export async function applyProposal(id: string, options: ApplyOptions): Promise<Proposal> {
  const holder: { proposal: Proposal | null } = { proposal: null };
  await syncedTransaction([db.proposals, db.items, db.preferences, db.trust], async (tx) => {
    const proposal = await db.proposals.get(id);
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (proposal.status !== "pending") {
      throw new ManagerError("That proposal was already decided.");
    }
    const now = Date.now();
    const payload = { ...proposal.payload, ...(options.edits ?? {}) };
    const targetId = payload.targetId;
    const existing = targetId ? ((await db.items.get(targetId)) ?? null) : null;
    let plan;
    try {
      plan = planProposalWrite(proposal, payload, { existing, now });
    } catch (error) {
      if (error instanceof ManagerPlanError) throw new ManagerError(error.message);
      throw error;
    }
    for (const row of plan.rows) {
      await tx.put(row.table, row.row);
    }
    holder.proposal = {
      ...proposal,
      applied: plan.applied,
      undoPayload: plan.undoPayload,
      autoApplied: options.status === "auto_applied",
      status: options.status,
      decidedAt: now,
    };
    await tx.put("proposals", holder.proposal);
    if (options.outcome) await writeTrust(tx, proposal.actionClass, options.outcome);
  });
  if (!holder.proposal) throw new ManagerError("That proposal is gone.");
  return holder.proposal;
}

export async function rejectProposal(id: string): Promise<Proposal> {
  const holder: { proposal: Proposal | null } = { proposal: null };
  await syncedTransaction([db.proposals, db.trust], async (tx) => {
    const proposal = await db.proposals.get(id);
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (proposal.status !== "pending") {
      throw new ManagerError("That proposal was already decided.");
    }
    holder.proposal = { ...proposal, status: "rejected", decidedAt: Date.now() };
    await tx.put("proposals", holder.proposal);
    await writeTrust(tx, proposal.actionClass, "reject");
  });
  if (!holder.proposal) throw new ManagerError("That proposal is gone.");
  return holder.proposal;
}

/**
 * The path a review card takes. An unedited accept is evidence for trust; an
 * edited one is evidence for preferences instead.
 */
export async function acceptProposal(id: string, edits?: ProposalPayload): Promise<Proposal> {
  const edited = edits !== undefined && Object.keys(edits).length > 0;
  const proposal = await applyProposal(id, {
    status: "accepted",
    edits,
    outcome: edited ? "edit" : "accept",
  });
  if (edited) await refreshPreferenceCandidates();
  return proposal;
}

/** Answering a question is an accept with the answer as its applied state. */
export async function answerQuestion(id: string, answer: string): Promise<Proposal> {
  const proposal = await applyProposal(id, {
    status: "accepted",
    edits: { answer },
    outcome: "accept",
  });
  return proposal;
}

/**
 * Email proposals are decided in the app but executed by the agent, which is
 * the only process holding the mailbox connection. Accepting records the
 * decision; the next manager run performs it and fills in `applied`.
 */
export async function decideEmailProposal(
  id: string,
  decision: "accepted" | "undone",
): Promise<Proposal> {
  const holder: { proposal: Proposal | null } = { proposal: null };
  await syncedTransaction([db.proposals, db.trust], async (tx) => {
    const proposal = await db.proposals.get(id);
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (decision === "accepted" && proposal.status !== "pending") {
      throw new ManagerError("That proposal was already decided.");
    }
    if (decision === "undone" && proposal.status !== "auto_applied" && proposal.status !== "accepted") {
      throw new ManagerError("Only an applied proposal can be undone.");
    }
    holder.proposal = { ...proposal, status: decision, decidedAt: Date.now() };
    await tx.put("proposals", holder.proposal);
    // Accepting is clean evidence for autonomy; undoing is evidence against it.
    await writeTrust(tx, proposal.actionClass, decision === "accepted" ? "accept" : "reject");
  });
  if (!holder.proposal) throw new ManagerError("That proposal is gone.");
  return holder.proposal;
}

/** Put the store back exactly as the proposal found it. */
export async function undoProposal(id: string): Promise<Proposal> {
  const holder: { proposal: Proposal | null } = { proposal: null };
  await syncedTransaction([db.proposals, db.items, db.preferences, db.trust], async (tx) => {
    const proposal = await db.proposals.get(id);
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (proposal.status !== "auto_applied" && proposal.status !== "accepted") {
      throw new ManagerError("Only an applied proposal can be undone.");
    }
    if (!proposal.undoPayload) throw new ManagerError("That proposal has nothing to undo.");
    const now = Date.now();
    const decidedAt = proposal.decidedAt ?? 0;
    for (const createdId of proposal.undoPayload.created) {
      const current = await db.items.get(createdId);
      if (current && current.updatedAt > decidedAt) {
        throw new ManagerError("That item changed after the manager's edit; undo would overwrite it.");
      }
      // Hide, do not erase: the rest of the app leaves tombstones so a deletion
      // still syncs to every device.
      if (current) await tx.put("items", { ...current, deletedAt: now, updatedAt: now });
    }
    for (const row of proposal.undoPayload.previous) {
      const current = await db.items.get(row.id);
      if (current && current.updatedAt > decidedAt) {
        throw new ManagerError("That item changed after the manager's edit; undo would overwrite it.");
      }
      await tx.put("items", { ...row, updatedAt: now });
    }
    for (const preferenceId of proposal.undoPayload.preferences ?? []) {
      await tx.del("preferences", preferenceId);
    }
    holder.proposal = { ...proposal, status: "undone", decidedAt: now };
    await tx.put("proposals", holder.proposal);
    // Undo is an explicit correction, so it also teaches trust to ask again.
    await writeTrust(tx, proposal.actionClass, "reject");
  });
  if (!holder.proposal) throw new ManagerError("That proposal is gone.");
  return holder.proposal;
}

export async function trustFor(actionClass: string): Promise<TrustRow> {
  return (await db.trust.get(actionClass)) ?? initialTrust(actionClass, Date.now());
}

/**
 * A correction made after the manager applied something. The item itself has
 * already been saved through the normal editor; this records the manager-side
 * feedback and folds the new values into `applied` so preferences can learn
 * from the same payload/applied diff as a review-card edit.
 */
export async function recordManagerCorrection(
  id: string,
  patch: ProposalPayload,
): Promise<Proposal | null> {
  const holder: { proposal: Proposal | null } = { proposal: null };
  await syncedTransaction([db.proposals, db.trust], async (tx) => {
    const proposal = await db.proposals.get(id);
    if (!proposal) return;
    if (proposal.status !== "auto_applied" && proposal.status !== "accepted") return;
    holder.proposal = {
      ...proposal,
      applied: { ...(proposal.applied ?? proposal.payload), ...patch },
      correctedAt: Date.now(),
    };
    await tx.put("proposals", holder.proposal);
    await writeTrust(tx, proposal.actionClass, "edit");
  });
  if (holder.proposal) await refreshPreferenceCandidates();
  return holder.proposal;
}

export async function recordOutcome(
  actionClass: string,
  outcome: TrustOutcome,
): Promise<TrustRow> {
  await syncedTransaction([db.trust], async (tx) => writeTrust(tx, actionClass, outcome));
  return trustFor(actionClass);
}

/** The knowledge page's three-way control. `never` pins a class off for good. */
export async function setTrustLevel(actionClass: string, level: TrustLevel): Promise<TrustRow> {
  const holder: { row: TrustRow | null } = { row: null };
  await syncedTransaction([db.trust], async (tx) => {
    const previous = (await db.trust.get(actionClass)) ?? initialTrust(actionClass, Date.now());
    holder.row = { ...previous, level, updatedAt: Date.now() };
    await tx.put("trust", holder.row);
  });
  if (!holder.row) throw new ManagerError("That trust row is gone.");
  return holder.row;
}

export async function startRun(trigger: RunTrigger, model = ""): Promise<RunLog> {
  const run: RunLog = {
    id: uid("r"),
    trigger,
    startedAt: Date.now(),
    endedAt: null,
    model,
    tokensIn: 0,
    tokensOut: 0,
    actions: 0,
    status: "ok",
    error: null,
  };
  await syncedTransaction([db.runLog], async (tx) => {
    await tx.put("runLog", run);
  });
  return run;
}

export interface RunPatch {
  status?: RunStatus;
  actions?: number;
  error?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  usageReported?: boolean;
}

/** Close a run. Always called, including on failure, so no run stays open. */
export async function finishRun(id: string, patch: RunPatch = {}): Promise<RunLog> {
  const holder: { run: RunLog | null } = { run: null };
  await syncedTransaction([db.runLog], async (tx) => {
    const run = await db.runLog.get(id);
    if (!run) throw new ManagerError("That run is gone.");
    holder.run = {
      ...run,
      ...patch,
      endedAt: Date.now(),
    };
    await tx.put("runLog", holder.run);
  });
  if (!holder.run) throw new ManagerError("That run is gone.");
  return holder.run;
}

export async function listRuns(limit = 20): Promise<RunLog[]> {
  const rows = await db.runLog.orderBy("startedAt").reverse().limit(limit).toArray();
  return rows;
}

export interface NewPreference {
  domain: PreferenceDomain;
  statement: string;
  origin?: Preference["origin"];
  evidenceProposalIds?: string[];
  status?: PreferenceStatus;
}

export async function createPreference(input: NewPreference): Promise<Preference> {
  const evidence = input.evidenceProposalIds ?? [];
  const preference: Preference = {
    id: uid("pref"),
    domain: input.domain,
    statement: input.statement,
    evidenceCount: evidence.length,
    evidenceProposalIds: evidence,
    status: input.status ?? "proposed",
    origin: input.origin ?? "user",
    createdAt: Date.now(),
  };
  await syncedTransaction([db.preferences], async (tx) => {
    await tx.put("preferences", preference);
  });
  return preference;
}

export async function listPreferences(status?: PreferenceStatus): Promise<Preference[]> {
  const rows = status
    ? await db.preferences.where("status").equals(status).toArray()
    : await db.preferences.toArray();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function setPreferenceStatus(
  id: string,
  status: PreferenceStatus,
): Promise<Preference> {
  const holder: { preference: Preference | null } = { preference: null };
  await syncedTransaction([db.preferences], async (tx) => {
    const row = await db.preferences.get(id);
    if (!row) throw new ManagerError("That preference is gone.");
    holder.preference = { ...row, status };
    await tx.put("preferences", holder.preference);
  });
  if (!holder.preference) throw new ManagerError("That preference is gone.");
  return holder.preference;
}

/**
 * Forgetting keeps a tombstone: without it, the same three edits would derive
 * the same suggestion again next week. The evidence links are cleared so the
 * old proposals cannot resurrect it either.
 */
export async function forgetPreference(id: string): Promise<void> {
  await syncedTransaction([db.preferences], async (tx) => {
    const row = await db.preferences.get(id);
    if (!row) return;
    await tx.put("preferences", {
      ...row,
      status: "rejected",
      evidenceProposalIds: [],
      evidenceCount: 0,
    });
  });
}

/** Turn three matching edits into one proposed preference, once. */
export async function refreshPreferenceCandidates(): Promise<Preference[]> {
  const proposals = await db.proposals.toArray();
  const candidates = preferenceCandidates(proposals);
  if (candidates.length === 0) return [];
  const existing = await listPreferences();
  const rows = newPreferenceRows(candidates, existing, Date.now());
  if (rows.length === 0) return [];
  await syncedTransaction([db.preferences], async (tx) => {
    for (const row of rows) await tx.put("preferences", row);
  });
  return rows;
}
