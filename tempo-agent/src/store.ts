import type { Item } from "../../Tempo/src/types";
import { planProposalWrite, type PlannedWrite } from "../../Tempo/src/lib/manager/apply";
import { ManagerError } from "../../Tempo/src/lib/manager/errors";
import { initialTrust, nextTrust, type TrustOutcome } from "../../Tempo/src/lib/manager/trust";
import type {
  Preference,
  PreferenceStatus,
  Proposal,
  ProposalPayload,
  RunLog,
  RunStatus,
  RunTrigger,
  SourceKind,
  TrustRow,
} from "../../Tempo/src/lib/manager/types";
import type { SyncRow } from "../../Tempo/src/lib/sync/types";
import type { SyncReplica } from "../../Tempo/src/lib/sync/replica";
import { newId } from "./ids";

/**
 * The manager's tables, read and written through the journal replica. A
 * proposal and the rows it changes go into one batch, so the audit trail and
 * the effect can never disagree.
 */

export interface NewProposalInput {
  kind: Proposal["kind"];
  actionClass: string;
  payload: ProposalPayload;
  rationale: string;
  confidence: number;
  sourceKind: SourceKind;
  sourceRef: string | null;
  sourceExcerpt?: string | null;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export class ManagerStore {
  constructor(
    readonly replica: SyncReplica,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  items(): Item[] {
    return this.replica.list("items") as unknown as Item[];
  }

  getItem(id: string): Item | null {
    return (this.replica.get("items", id) as unknown as Item) ?? null;
  }

  getProposal(id: string): Proposal | null {
    return (this.replica.get("proposals", id) as unknown as Proposal) ?? null;
  }

  preferences(): Preference[] {
    return this.replica.list("preferences") as unknown as Preference[];
  }

  trustFor(actionClass: string): TrustRow {
    const row = this.replica.get("trust", actionClass) as unknown as TrustRow | null;
    return row ?? initialTrust(actionClass, this.clock());
  }

  runs(limit = 20): RunLog[] {
    return (this.replica.list("runLog") as unknown as RunLog[])
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  makeProposal(input: NewProposalInput): Proposal {
    return {
      id: newId("p"),
      kind: input.kind,
      actionClass: input.actionClass,
      payload: input.payload,
      applied: null,
      rationale: input.rationale,
      confidence: clamp(input.confidence),
      sourceKind: input.sourceKind,
      sourceRef: input.sourceRef,
      sourceExcerpt: input.sourceExcerpt ?? null,
      status: "pending",
      undoPayload: null,
      createdAt: this.clock(),
      decidedAt: null,
    };
  }

  /** Queue a proposal without applying it. */
  queueProposal(proposal: Proposal): void {
    this.replica.transact((tx) => {
      tx.put("proposals", proposal as unknown as SyncRow);
    });
  }

  /**
   * Email actions never write an item, so an earned-auto archive is recorded
   * as applied but waits for the next poll to touch the mailbox.
   */
  recordEmailAuto(proposal: Proposal): Proposal {
    const updated: Proposal = {
      ...proposal,
      autoApplied: true,
      status: "auto_applied",
      decidedAt: this.clock(),
    };
    this.replica.transact((tx) => {
      tx.put("proposals", updated as unknown as SyncRow);
    });
    return updated;
  }

  /** Apply a proposal, its rows and its trust evidence in one batch. */
  applyProposal(
    proposal: Proposal,
    plan: PlannedWrite,
    status: "auto_applied" | "accepted",
    outcome?: TrustOutcome,
  ): Proposal {
    const now = this.clock();
    const updated: Proposal = {
      ...proposal,
      applied: plan.applied,
      undoPayload: plan.undoPayload,
      autoApplied: status === "auto_applied",
      status,
      decidedAt: now,
    };
    this.replica.transact((tx) => {
      for (const row of plan.rows) tx.put(row.table, row.row as unknown as SyncRow);
      tx.put("proposals", updated as unknown as SyncRow);
      if (outcome) this.writeTrust(tx, proposal.actionClass, outcome);
    });
    return updated;
  }

  /** The agent only ever judges its own writes; the app records human ones. */
  recordOutcome(actionClass: string, outcome: TrustOutcome): TrustRow {
    let row: TrustRow | null = null;
    this.replica.transact((tx) => {
      row = this.writeTrust(tx, actionClass, outcome);
    });
    return row ?? this.trustFor(actionClass);
  }

  private writeTrust(
    tx: { put: (table: "trust", row: SyncRow) => void },
    actionClass: string,
    outcome: TrustOutcome,
  ): TrustRow {
    const previous = this.replica.get("trust", actionClass) as unknown as TrustRow | null;
    const next = nextTrust(previous ?? undefined, actionClass, outcome, this.clock());
    tx.put("trust", next as unknown as SyncRow);
    return next;
  }

  startRun(trigger: RunTrigger, model: string): RunLog {
    const run: RunLog = {
      id: newId("r"),
      trigger,
      startedAt: this.clock(),
      endedAt: null,
      model,
      tokensIn: 0,
      tokensOut: 0,
      actions: 0,
      status: "ok",
      error: null,
    };
    this.replica.transact((tx) => {
      tx.put("runLog", run as unknown as SyncRow);
    });
    return run;
  }

  finishRun(
    id: string,
    patch: {
      status?: RunStatus;
      actions?: number;
      tokensIn?: number;
      tokensOut?: number;
      usageReported?: boolean;
      error?: string | null;
    } = {},
  ): RunLog {
    const current = this.replica.get("runLog", id) as unknown as RunLog | null;
    if (!current) throw new ManagerError("That run is gone.");
    const next: RunLog = { ...current, ...patch, endedAt: this.clock() };
    this.replica.transact((tx) => {
      tx.put("runLog", next as unknown as SyncRow);
    });
    return next;
  }

  /** Email proposals have no item to restore; undo is a mailbox instruction. */
  requestEmailUndo(id: string): Proposal {
    const proposal = this.getProposal(id);
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (proposal.kind !== "label_email" && proposal.kind !== "archive_email") {
      throw new ManagerError("That is not an email proposal.");
    }
    if (proposal.status !== "accepted" && proposal.status !== "auto_applied") {
      throw new ManagerError("Only an applied proposal can be undone.");
    }
    const updated: Proposal = {
      ...proposal,
      status: "undone",
      decidedAt: this.clock(),
    };
    this.replica.transact((tx) => {
      tx.put("proposals", updated as unknown as SyncRow);
      this.writeTrust(tx, proposal.actionClass, "reject");
    });
    return updated;
  }

  /** Surface an approved email action that could not be carried out yet. */
  setExecutionError(id: string, message: string): void {
    const current = this.getProposal(id);
    if (!current) return;
    this.replica.transact((tx) => {
      tx.put("proposals", {
        ...current,
        payload: { ...current.payload, executionError: message },
      } as unknown as SyncRow);
    });
  }

  /** Record that the agent carried out an email decision (or reversed one). */
  setApplied(id: string, applied: Proposal["applied"]): void {
    const current = this.replica.get("proposals", id) as unknown as Proposal | null;
    if (!current) return;
    const clean = applied ? { ...applied } : null;
    const payload = { ...current.payload };
    // A retry that finally worked should not keep showing the old failure.
    if (clean) {
      delete clean.executionError;
      delete payload.executionError;
    }
    this.replica.transact((tx) => {
      tx.put("proposals", { ...current, applied: clean, payload } as unknown as SyncRow);
    });
  }

  setPreferenceStatus(id: string, status: PreferenceStatus): void {
    const current = this.replica.get("preferences", id) as unknown as Preference | null;
    if (!current) return;
    this.replica.transact((tx) => {
      tx.put("preferences", { ...current, status } as unknown as SyncRow);
    });
  }

  /** Reverse an applied proposal, guarding later edits the same way the app does. */
  undoProposal(id: string): Proposal {
    const proposal = this.replica.get("proposals", id) as unknown as Proposal | null;
    if (!proposal) throw new ManagerError("That proposal is gone.");
    if (proposal.status !== "auto_applied" && proposal.status !== "accepted") {
      throw new ManagerError("Only an applied proposal can be undone.");
    }
    if (!proposal.undoPayload) throw new ManagerError("That proposal has nothing to undo.");
    const now = this.clock();
    const decidedAt = proposal.decidedAt ?? 0;
    for (const createdId of proposal.undoPayload.created) {
      const current = this.getItem(createdId);
      if (current && current.updatedAt > decidedAt) {
        throw new ManagerError("That item changed after the manager's edit; undo would overwrite it.");
      }
    }
    for (const row of proposal.undoPayload.previous) {
      const current = this.getItem(row.id);
      if (current && current.updatedAt > decidedAt) {
        throw new ManagerError("That item changed after the manager's edit; undo would overwrite it.");
      }
    }

    const updated: Proposal = { ...proposal, status: "undone", decidedAt: now };
    this.replica.transact((tx) => {
      for (const createdId of proposal.undoPayload?.created ?? []) {
        const current = this.getItem(createdId);
        if (current) {
          tx.put("items", { ...current, deletedAt: now, updatedAt: now } as unknown as SyncRow);
        }
      }
      for (const row of proposal.undoPayload?.previous ?? []) {
        tx.put("items", { ...row, updatedAt: now } as unknown as SyncRow);
      }
      for (const preferenceId of proposal.undoPayload?.preferences ?? []) {
        tx.del("preferences", preferenceId);
      }
      tx.put("proposals", updated as unknown as SyncRow);
      this.writeTrust(tx, proposal.actionClass, "reject");
    });
    return updated;
  }
}

/** Build the write plan for a proposal against the replica's current rows. */
export function planFor(store: ManagerStore, proposal: Proposal, payload: ProposalPayload): PlannedWrite {
  const targetId = payload.targetId;
  const existing = targetId ? store.getItem(targetId) : null;
  return planProposalWrite(proposal, payload, { existing, now: proposal.createdAt });
}
