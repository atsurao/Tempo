import type { ProposalKind, TrustLevel, Verdict } from "./types";

/**
 * The four tests, evaluated in code before any write. The order matters: the
 * hard `never` list is checked first and is not a secret the model can talk its
 * way past, and every uncertainty resolves toward asking.
 */

/** Classes that never auto-apply, whatever the trust counters have learned. */
export const NEVER_AUTO_CLASSES: readonly string[] = [
  "delete_series",
  "create_event_recurring",
  "send_email",
  "delete_item_before_today",
  "modify_past_events",
  "change_recurrence_of_existing_series",
];

/**
 * Kinds that must always be a decision, never an after-the-fact notice. A
 * question filed as "applied" is invisible in the queue, which is exactly
 * backwards: the learning window is when the manager asks most.
 */
export const ALWAYS_ASK_KINDS: readonly ProposalKind[] = ["question", "label_email"];

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.7;

/**
 * A confirmation with an exact date and time can be a little less certain than
 * a task parsed out of prose, because the evidence is checkable.
 */
const THRESHOLDS: Record<string, number> = {
  create_event_from_email_explicit_datetime: 0.8,
  create_task_from_email: 0.85,
};

export function thresholdFor(actionClass: string): number {
  return THRESHOLDS[actionClass] ?? DEFAULT_CONFIDENCE_THRESHOLD;
}

export interface PolicyInput {
  /** Optional so the policy stays usable on a bare action class. */
  kind?: ProposalKind;
  actionClass: string;
  confidence: number;
  /** Creating, moving, completing and labelling can all be undone. */
  reversible: boolean;
  /** Would edit or remove something the user made, rather than add to it. */
  touchesUserData: boolean;
  /** Would double-book, displace a routine, or break a dependency. */
  conflicts: boolean;
  trustLevel: TrustLevel;
  /**
   * True only for a sender the user allowlisted. Archiving may earn `auto`
   * there and nowhere else; a human's mail always asks.
   */
  allowlisted?: boolean;
  /** Overrides `thresholdFor`; tests and future per-class settings use it. */
  threshold?: number;
}

export function shouldAutoApply(input: PolicyInput): Verdict {
  if (NEVER_AUTO_CLASSES.includes(input.actionClass)) return "never";
  if (input.trustLevel === "never") return "never";
  if (input.kind && ALWAYS_ASK_KINDS.includes(input.kind)) return "ask";
  // Archiving is reversible, but only a sender the user allowlisted can earn
  // the right to do it unattended.
  if (input.kind === "archive_email" && !input.allowlisted) return "ask";
  if (!input.reversible) return "ask";
  if (input.touchesUserData) return "ask";
  if (input.conflicts) return "ask";
  const threshold = input.threshold ?? thresholdFor(input.actionClass);
  if (!Number.isFinite(input.confidence) || input.confidence < threshold) return "ask";
  return input.trustLevel === "auto" ? "auto" : "ask";
}
