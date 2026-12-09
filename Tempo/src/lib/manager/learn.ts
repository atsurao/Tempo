import { uid } from "../id";
import { extractDeltas, type LearnedDelta } from "./apply";
import type { Preference, Proposal } from "./types";

/**
 * Preference extraction. The manager learns from edits, not from praise: three
 * separate proposals where the user changed the same field the same way become
 * one candidate the user can accept or reject.
 */

export const EVIDENCE_THRESHOLD = 3;

export interface PreferenceCandidate {
  key: string;
  domain: LearnedDelta["domain"];
  statement: string;
  evidence: string[];
}

/**
 * Candidates from the proposals that carry both an intent and an applied
 * state. `payload` is the original intent; `applied` is what the user finally
 * approved. Accepts teach, and so do auto-applied rows the user later
 * corrected in Activity.
 */
export function preferenceCandidates(
  proposals: Proposal[],
  threshold = EVIDENCE_THRESHOLD,
): PreferenceCandidate[] {
  const groups = new Map<string, { delta: LearnedDelta; evidence: Set<string> }>();
  for (const proposal of proposals) {
    if (!proposal.applied) continue;
    if (proposal.status !== "accepted" && proposal.correctedAt == null) continue;
    if (proposal.kind === "question" || proposal.kind === "add_preference") continue;
    const deltas = extractDeltas(proposal.payload, proposal.applied);
    for (const delta of deltas) {
      const group = groups.get(delta.key) ?? { delta, evidence: new Set<string>() };
      group.evidence.add(proposal.id);
      groups.set(delta.key, group);
    }
  }

  return [...groups.values()]
    .filter((group) => group.evidence.size >= threshold)
    .map((group) => ({
      key: group.delta.key,
      domain: group.delta.domain,
      statement: group.delta.statement,
      evidence: [...group.evidence],
    }))
    .sort((a, b) => b.evidence.length - a.evidence.length);
}

/** Candidate rows not already known, as proposed preferences awaiting a tap. */
export function newPreferenceRows(
  candidates: PreferenceCandidate[],
  existing: Preference[],
  now: number,
): Preference[] {
  const known = new Set(existing.map((preference) => preference.statement));
  return candidates
    .filter((candidate) => !known.has(candidate.statement))
    .map((candidate) => ({
      id: uid("pref"),
      domain: candidate.domain,
      statement: candidate.statement,
      evidenceCount: candidate.evidence.length,
      evidenceProposalIds: candidate.evidence,
      status: "proposed",
      origin: "extracted",
      createdAt: now,
    }));
}

/**
 * A preference the user deletes must not be re-derived from its old evidence,
 * so deleting also marks the supporting proposals as no longer teaching.
 */
export function evidenceIdsOf(preference: Preference): string[] {
  return preference.evidenceProposalIds.slice(0, 50);
}
