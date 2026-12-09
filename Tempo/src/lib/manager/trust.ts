import type { TrustLevel, TrustRow } from "./types";

/**
 * Trust is per action class, not per kind. "Create an event from a flight
 * confirmation" is a different job from "create an event from a vague mention",
 * and only one of them should ever earn the right to run unattended.
 */

export const ASKS_BEFORE_AUTO = 3;
export const ACCEPTS_BEFORE_AUTO = 5;

export type TrustOutcome = "accept" | "edit" | "reject";

export function initialTrust(actionClass: string, at: number): TrustRow {
  return {
    id: actionClass,
    actionClass,
    asksRemaining: ASKS_BEFORE_AUTO,
    accepts: 0,
    edits: 0,
    rejects: 0,
    level: "ask",
    updatedAt: at,
  };
}

export function nextTrust(
  previous: TrustRow | undefined,
  actionClass: string,
  outcome: TrustOutcome,
  at: number,
): TrustRow {
  const row = previous ?? initialTrust(actionClass, at);
  // Never is the person's hard override; training must not unlock it.
  if (row.level === "never") return { ...row, updatedAt: at };
  if (outcome === "reject") {
    // A rejection is a hard reset: no gradual decay, no "almost trusted".
    return {
      ...row,
      asksRemaining: ASKS_BEFORE_AUTO,
      rejects: row.rejects + 1,
      level: "ask",
      updatedAt: at,
    };
  }
  if (outcome === "edit") {
    // An edit is information for preferences, not evidence for autonomy.
    return { ...row, edits: row.edits + 1, updatedAt: at };
  }

  const accepts = row.accepts + 1;
  const asksRemaining = Math.max(0, row.asksRemaining - 1);
  const level: TrustLevel =
    asksRemaining === 0 && accepts >= ACCEPTS_BEFORE_AUTO && row.rejects === 0 ? "auto" : row.level;
  return { ...row, accepts, asksRemaining, level, updatedAt: at };
}
