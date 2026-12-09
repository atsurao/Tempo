import { useLiveQuery } from "dexie-react-hooks";
import { db } from "./db";
import type { Preference, Proposal, RunLog, TrustRow } from "../lib/manager/types";

/** One definition for what "waiting for you" means, shared by every surface. */
export const WAITING_PROPOSAL_STATUS = "pending" as const;

export function isWaitingOnUser(proposal: Pick<Proposal, "status">): boolean {
  return proposal.status === WAITING_PROPOSAL_STATUS;
}

/** Live views of the manager's four sync tables, newest first. */
export function useProposals(): Proposal[] {
  return useLiveQuery(() => db.proposals.orderBy("createdAt").reverse().toArray(), []) ?? [];
}

/** Only a waiting proposal needs a decision; applied and decided rows do not. */
export function usePendingProposalCount(): number {
  return (
    useLiveQuery(
      () => db.proposals.where("status").equals(WAITING_PROPOSAL_STATUS).count(),
      [],
    ) ?? 0
  );
}

export function useTrustRows(): TrustRow[] {
  return (
    useLiveQuery(() => db.trust.toArray(), []) ?? []
  ).sort((a, b) => b.accepts - a.accepts || a.actionClass.localeCompare(b.actionClass));
}

export function usePreferences(): Preference[] {
  return (
    useLiveQuery(() => db.preferences.orderBy("createdAt").reverse().toArray(), []) ?? []
  );
}

export function useRunLog(limit = 20): RunLog[] {
  return (
    useLiveQuery(
      () => db.runLog.orderBy("startedAt").reverse().limit(limit).toArray(),
      [limit],
    ) ?? []
  );
}
