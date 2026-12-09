import {
  applyProposal,
  createProposal,
  finishRun,
  startRun,
  trustFor,
} from "../../db/managerDb";
import { shouldAutoApply } from "./policy";
import type { ProposedAction } from "./tools";
import type { Proposal, ProposalKind, RunLog, RunTrigger, Verdict } from "./types";

/**
 * One intent, one run. There is no conversation here: the loop records what it
 * wants to do, the policy says whether it may, and the run log closes even when
 * something throws. Phase 2 adds the model; the shape does not change.
 */

/** Whether undoing this kind of change is a clean operation. */
export const REVERSIBLE_KINDS: Record<ProposalKind, boolean> = {
  create_event: true,
  create_task: true,
  update_item: true,
  complete_task: true,
  delete_item: false,
  label_email: true,
  archive_email: true,
  add_preference: true,
  question: true,
};

/** Whether the change edits or removes something the user made. */
export const USER_DATA_KINDS: Record<ProposalKind, boolean> = {
  create_event: false,
  create_task: false,
  update_item: true,
  complete_task: true,
  delete_item: true,
  label_email: false,
  archive_email: false,
  add_preference: true,
  question: false,
};

export interface RunOptions {
  trigger?: RunTrigger;
  /**
   * During the learning window a reversible action that would be eligible for
   * auto-apply still applies, then asks for confirmation after the fact. It
   * never lowers the confidence or evidence bar — only the trust counter.
   */
  learningMode?: boolean;
  /** True when the intent would double-book or displace something. */
  conflicts?: boolean;
}

export interface RunOutcome {
  run: RunLog;
  proposal: Proposal;
  verdict: Verdict;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs are serialized: a scheduled run and a manual ask must not interleave
 * their proposals and run rows. Chaining keeps order without a second lock.
 */
let queue: Promise<unknown> = Promise.resolve();

export function runIntent(
  action: ProposedAction,
  options: RunOptions = {},
): Promise<RunOutcome> {
  const next = queue.then(() => runOnce(action, options));
  queue = next.catch(() => undefined);
  return next;
}

async function runOnce(
  action: ProposedAction,
  options: RunOptions,
): Promise<RunOutcome> {
  const run = await startRun(options.trigger ?? "on_demand");
  try {
    const proposal = await createProposal(action);
    const trust = await trustFor(action.actionClass);
    const policyInput = {
      kind: action.kind,
      actionClass: action.actionClass,
      confidence: action.confidence,
      reversible: REVERSIBLE_KINDS[action.kind],
      touchesUserData: USER_DATA_KINDS[action.kind],
      conflicts: options.conflicts ?? false,
      trustLevel: trust.level,
    };

    let verdict = shouldAutoApply(policyInput);
    if (verdict === "ask" && options.learningMode !== false) {
      // Would this be allowed if the class were already trusted? If yes, the
      // only thing standing in the way is trust, which the window is for.
      const eligible = shouldAutoApply({ ...policyInput, trustLevel: "auto" });
      if (eligible === "auto") verdict = "auto";
    }

    const applied =
      verdict === "auto"
        ? await applyProposal(proposal.id, { status: "auto_applied" })
        : proposal;
    const finished = await finishRun(run.id, {
      actions: verdict === "auto" ? 1 : 0,
      status: "ok",
    });
    return { run: finished, proposal: applied, verdict };
  } catch (error) {
    await finishRun(run.id, { status: "error", error: messageOf(error) }).catch(() => undefined);
    throw error;
  }
}
