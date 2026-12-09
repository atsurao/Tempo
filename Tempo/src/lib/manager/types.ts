import type { Item } from "../../types";

/**
 * The manager's nouns. Everything it wants to do becomes one `Proposal` row,
 * whether or not it was allowed to apply itself, so undo and the activity log
 * are one code path rather than a special case per action.
 */

export type ProposalKind =
  | "create_event"
  | "create_task"
  | "update_item"
  | "delete_item"
  | "complete_task"
  | "label_email"
  | "archive_email"
  | "add_preference"
  | "question";

export type ProposalStatus =
  | "pending"
  | "auto_applied"
  | "accepted"
  | "rejected"
  | "undone"
  | "superseded";

export type SourceKind = "email" | "schedule_audit" | "quick_add" | "user_ask" | "manual";

/** `never` is part of trust so the knowledge page can pin a class off. */
export type TrustLevel = "ask" | "auto" | "never";

export type RunTrigger = "morning" | "evening" | "mail_poll" | "on_demand";

/**
 * What the manager wants to change, in item terms. `targetId` names the row an
 * update, completion or deletion is about; the rest is the item field set, so
 * accepting a proposal with edits is a plain merge.
 */
export interface ProposalPayload extends Partial<Omit<Item, "id">> {
  targetId?: string;
  /** A question's text, when the proposal asks instead of changing something. */
  question?: string;
  /** Buttons to offer with a question. Free text is always allowed too. */
  options?: string[];
  /** The answer a question proposal received, if any. */
  answer?: string;
  /** A standing preference the model wants the user to confirm. */
  statement?: string;
  preferenceDomain?: PreferenceDomain;
  /** The Gmail folder a label/archive proposal names. */
  emailFolder?: string;
  /** The label to apply, for a label proposal. */
  label?: string;
  /** Why an approved email action could not be carried out yet. */
  executionError?: string;
  /** The message id, kept separately from targetId for email actions. */
  messageId?: string;
}

/** Exactly what an undo has to put back. */
export interface UndoPayload {
  /** Item rows this proposal created; undoing hides them. */
  created: string[];
  /** Complete prior item rows a proposal replaced; undoing writes them back. */
  previous: Item[];
  /** Preferences this proposal created; undoing deletes them. */
  preferences?: string[];
}

export interface Proposal {
  id: string;
  kind: ProposalKind;
  /** Shape of action plus shape of evidence, e.g. `create_event_from_email_explicit_datetime`. */
  actionClass: string;
  payload: ProposalPayload;
  /** Final state after acceptance or edit — the source of preference learning. */
  applied: ProposalPayload | null;
  /** True when the policy, not a person, applied it. Kept after undo for the report. */
  autoApplied?: boolean;
  /** Set when Activity's Correct saved this proposal's item after it applied. */
  correctedAt?: number;
  rationale: string;
  confidence: number;
  sourceKind: SourceKind;
  /** The Gmail message id, when the evidence was an email. */
  sourceRef: string | null;
  /** The original line from the mail, so a card can show its evidence. */
  sourceExcerpt?: string | null;
  status: ProposalStatus;
  undoPayload: UndoPayload | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface TrustRow {
  /** Synced rows need an id; for trust it is the action class itself. */
  id: string;
  actionClass: string;
  /** Asks left before this class may run unattended. */
  asksRemaining: number;
  accepts: number;
  edits: number;
  rejects: number;
  level: TrustLevel;
  updatedAt: number;
}

export type PreferenceDomain = "duration" | "time_of_day" | "scheduling" | "email" | "other";

export type PreferenceStatus = "proposed" | "active" | "rejected";

export interface Preference {
  id: string;
  domain: PreferenceDomain;
  /** One sentence, injected into prompts verbatim when active. */
  statement: string;
  evidenceCount: number;
  evidenceProposalIds: string[];
  status: PreferenceStatus;
  origin: "extracted" | "user" | "agent_suggested";
  createdAt: number;
}

export type RunStatus = "ok" | "error" | "capped" | "paused";

export interface RunLog {
  id: string;
  trigger: RunTrigger;
  startedAt: number;
  endedAt: number | null;
  model: string;
  tokensIn: number;
  tokensOut: number;
  /** False when the provider answered without a usage block. */
  usageReported?: boolean;
  /** Writes this run actually made. */
  actions: number;
  status: RunStatus;
  error: string | null;
}

/** What one run decided to do with a newly recorded proposal. */
export type Verdict = "auto" | "ask" | "never";
