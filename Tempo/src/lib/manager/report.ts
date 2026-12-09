import type { Proposal, RunLog } from "./types";

/**
 * The week-one shadow report, kept as a pure function so the numbers on the
 * Activity tab can be tested without a database or a clock.
 */

export const REPORT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReportActionClass {
  actionClass: string;
  total: number;
  undone: number;
  dismissed: number;
  corrected: number;
}

export interface ManagerReport {
  /** Proposals decided in the window, whether applied or dismissed. */
  filed: number;
  autoApplied: number;
  accepted: number;
  undone: number;
  dismissed: number;
  corrected: number;
  /** Proposals still waiting on a decision. */
  waiting: number;
  runs: number;
  failedRuns: number;
  tokens: number;
  tokensPerDay: number;
  actions: ReportActionClass[];
}

export function buildWeeklyReport(
  proposals: Proposal[],
  runs: RunLog[],
  now: number,
  days = REPORT_DAYS,
): ManagerReport {
  const windowStart = now - days * DAY_MS;
  const inWindow = (value: number | null | undefined): value is number =>
    value != null && value >= windowStart && value <= now;

  const decided = proposals.filter((proposal) => inWindow(proposal.decidedAt));
  const waiting = proposals.filter(
    (proposal) => proposal.status === "pending" && inWindow(proposal.createdAt),
  );
  const count = (status: Proposal["status"]) =>
    decided.filter((proposal) => proposal.status === status).length;

  const byClass = new Map<string, ReportActionClass>();
  for (const proposal of decided) {
    const row = byClass.get(proposal.actionClass) ?? {
      actionClass: proposal.actionClass,
      total: 0,
      undone: 0,
      dismissed: 0,
      corrected: 0,
    };
    row.total += 1;
    if (proposal.status === "undone") row.undone += 1;
    if (proposal.status === "rejected") row.dismissed += 1;
    if (proposal.correctedAt != null) row.corrected += 1;
    byClass.set(proposal.actionClass, row);
  }

  const windowRuns = runs.filter((run) => inWindow(run.startedAt));
  const tokens = windowRuns.reduce((sum, run) => sum + run.tokensIn + run.tokensOut, 0);

  return {
    filed: decided.length,
    // An auto-applied action that was later undone keeps the historical flag,
    // so the report can still say what applied itself without a person.
    autoApplied: decided.filter(
      (proposal) =>
        proposal.status === "auto_applied" ||
        (proposal.status === "undone" && proposal.autoApplied === true),
    ).length,
    accepted: count("accepted"),
    undone: count("undone"),
    dismissed: count("rejected"),
    corrected: decided.filter((proposal) => proposal.correctedAt != null).length,
    waiting: waiting.length,
    runs: windowRuns.length,
    failedRuns: windowRuns.filter((run) => run.status === "error" || run.status === "capped").length,
    tokens,
    tokensPerDay: Math.round(tokens / days),
    actions: [...byClass.values()].sort(
      (a, b) =>
        b.undone + b.dismissed + b.corrected - (a.undone + a.dismissed + a.corrected) ||
        b.total - a.total ||
        a.actionClass.localeCompare(b.actionClass),
    ),
  };
}
