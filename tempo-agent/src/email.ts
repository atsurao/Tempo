import type { ModelClient } from "../../Tempo/src/lib/manager/model";
import { ManagerError } from "../../Tempo/src/lib/manager/errors";
import { calendarAnchor } from "../../Tempo/src/lib/manager/prompt";
import type { ProposedAction } from "../../Tempo/src/lib/manager/tools";
import type { Item } from "../../Tempo/src/types";
import type { Proposal, ProposalKind, ProposalPayload, RunLog } from "../../Tempo/src/lib/manager/types";
import type { SyncReplica } from "../../Tempo/src/lib/sync/replica";
import type { AgentConfig } from "./config";
import { isPaused, localDay } from "./config";
import {
  learningModeActive,
  type AgentState,
  type EmailCursor,
  type EmailLedgerEntry,
  type EmailState,
} from "./runtime";
import { ManagerStore } from "./store";
import { createWriter } from "./write";

/**
 * Email is read-only in the mailbox sense: only the named labels are ever
 * opened, only a snippet is fetched, and nothing is marked seen. A message is
 * remembered in the ledger so a re-poll cannot propose it twice.
 */

export interface MailMessage {
  folder: string;
  uid: number;
  messageId: string;
  from: string;
  subject: string;
  date: number;
  snippet: string;
}

export interface MailboxFolder {
  uidValidity: number;
  uids: number[];
}

/** The mailbox surface the poll needs. Tests pass an in-memory one. */
export interface Mailbox {
  folders(): Promise<string[]>;
  examine(folder: string): Promise<MailboxFolder>;
  fetch(folder: string, uids: number[]): Promise<MailMessage[]>;
  /** Copy into the label's folder; Gmail treats that as applying the label. */
  addLabel(folder: string, uid: number, labelFolder: string): Promise<void>;
  /** Move the label's copy back to the inbox, which removes the label. */
  removeLabel(labelFolder: string, messageId: string): Promise<void>;
  archive(folder: string, uid: number): Promise<void>;
  unarchive(messageId: string): Promise<void>;
  close(): Promise<void>;
}

export interface EmailCandidate {
  messageId: string;
  kind: ProposalKind | "none";
  title?: string;
  start?: number;
  end?: number;
  dueAt?: number;
  label?: string;
  confidence?: number;
  rationale?: string;
}

export interface EmailRunOutcome {
  run: RunLog;
  proposals: Proposal[];
  summary: string;
  tokensIn: number;
  tokensOut: number;
}

const MAX_MESSAGES_PER_POLL = 20;
const MAX_SNIPPET = 2000;
const MAX_TITLE = 160;
const MAX_RATIONALE = 240;
const TWO_YEARS = 2 * 365 * 24 * 3_600_000;

const JUNK_SENDERS =
  /(^|[<\s])(no-?reply|do-?not-?reply|notifications?|newsletter|mailer-daemon|bounce|calendar-notification)@/i;
const JUNK_SUBJECTS =
  /^(invitation|updated invitation|canceled event|accepted invitation|declined invitation|newsletter|your (daily|weekly) digest)\b/i;
const JUNK_DOMAINS = /@(e\.|email\.|mail\.|news\.|marketing\.)/i;

/** Cheap, deterministic rejects, before any token is spent. */
export function prefilter(message: MailMessage): string | null {
  const from = message.from.trim();
  if (!from) return "no sender";
  if (JUNK_SENDERS.test(from) || JUNK_DOMAINS.test(from)) return "automated sender";
  if (JUNK_SUBJECTS.test(message.subject.trim()) || /\bnewsletters?\b/i.test(message.subject)) {
    return "newsletter or calendar invite";
  }
  if (/^(re|fwd?):\s*$/i.test(message.subject.trim())) return "empty subject";
  return null;
}

/** Pull the first JSON object out of a reply, fenced or not. */
export function parseEmailCandidates(text: string): EmailCandidate[] {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = (fenced ? fenced[1] : text).trim();
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ManagerError("The email extractor did not return JSON.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.slice(start, end + 1));
  } catch {
    throw new ManagerError("The email extractor returned unreadable JSON.");
  }
  const rows = (parsed as { proposals?: unknown }).proposals;
  if (!Array.isArray(rows)) throw new ManagerError("The email extractor returned no proposals list.");
  return rows.slice(0, MAX_MESSAGES_PER_POLL).flatMap((row) => {
    if (typeof row !== "object" || row === null) return [];
    const item = row as Record<string, unknown>;
    const messageId = typeof item.messageId === "string" ? item.messageId.trim() : "";
    const kind = typeof item.kind === "string" ? item.kind : "none";
    if (!messageId || !["none", "create_event", "create_task", "question", "label_email", "archive_email"].includes(kind)) {
      return [];
    }
    return [
      {
        messageId,
        kind: kind as EmailCandidate["kind"],
        title: typeof item.title === "string" ? item.title : undefined,
        start: typeof item.start === "number" ? item.start : undefined,
        end: typeof item.end === "number" ? item.end : undefined,
        dueAt: typeof item.dueAt === "number" ? item.dueAt : undefined,
        label: typeof item.label === "string" ? item.label : undefined,
        confidence: typeof item.confidence === "number" ? item.confidence : undefined,
        rationale: typeof item.rationale === "string" ? item.rationale : undefined,
      },
    ];
  });
}

/** Compare the actual mailbox address, never a display name that mentions it. */
export function senderAddress(from: string): string {
  const angle = /<([^>]+)>/.exec(from);
  return (angle ? angle[1] : from).trim().toLowerCase();
}

export function isAllowlisted(from: string, allowlist: string[]): boolean {
  const address = senderAddress(from);
  if (!address.includes("@")) return false;
  return allowlist.some((entry) => {
    const wanted = entry.trim().toLowerCase();
    if (!wanted) return false;
    if (wanted.includes("@")) return address === wanted;
    return address.endsWith(`@${wanted.replace(/^@/, "")}`);
  });
}

function withinRange(value: number | undefined, now: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value - now) < TWO_YEARS;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** A real reason when the extractor omits its one-line rationale. */
function fallbackRationale(kind: EmailCandidate["kind"], message: MailMessage): string {
  switch (kind) {
    case "create_event":
      return "The message states a date and time for this event.";
    case "create_task":
      return "The message states a deadline for this task.";
    case "question":
      return "The message needs a decision before Tempo can act on it.";
    case "label_email":
      return "The message matches a label you watch.";
    case "archive_email":
      return "The message has no action and can be archived.";
    default:
      return `From “${message.subject}” in ${message.folder}.`;
  }
}

/**
 * Turn extractor rows into the same ProposedAction the tool loop emits, so
 * email writes go through the shared policy and apply planner.
 */
export function emailActions(
  candidates: EmailCandidate[],
  messages: MailMessage[],
  options: { allowlisted: string[]; now: number },
): ProposedAction[] {
  const byId = new Map(messages.map((message) => [message.messageId, message]));
  const actions: ProposedAction[] = [];

  for (const candidate of candidates) {
    if (candidate.kind === "none") continue;
    const message = byId.get(candidate.messageId);
    if (!message) continue;
    const title = clip(candidate.title ?? message.subject, MAX_TITLE);
    const confidence = Math.min(1, Math.max(0, candidate.confidence ?? 0.5));
    const sourceRef = message.messageId;
    const rationale = clip(
      candidate.rationale?.trim() || fallbackRationale(candidate.kind, message),
      MAX_RATIONALE,
    );

    if (candidate.kind === "create_event") {
      if (!title || !withinRange(candidate.start, options.now)) continue;
      const start = candidate.start;
      const end =
        withinRange(candidate.end, options.now) && candidate.end > start
          ? candidate.end
          : start + 60 * 60_000;
      actions.push({
        kind: "create_event",
        actionClass: "create_event_from_email_explicit_datetime",
        payload: { title, start, end, location: "" },
        rationale,
        confidence,
        sourceRef,
        sourceExcerpt: clip(message.snippet, 300),
      });
      continue;
    }

    if (candidate.kind === "create_task") {
      if (!title) continue;
      const payload: ProposalPayload = { title };
      if (withinRange(candidate.dueAt, options.now)) payload.dueAt = candidate.dueAt;
      actions.push({
        kind: "create_task",
        actionClass: "create_task_from_email",
        payload,
        rationale,
        confidence,
        sourceRef,
        sourceExcerpt: clip(message.snippet, 300),
      });
      continue;
    }

    if (candidate.kind === "question") {
      const question = clip(candidate.title ?? `What should Tempo do with “${message.subject}”?`, MAX_TITLE);
      actions.push({
        kind: "question",
        actionClass: "ask_user_from_email",
        payload: { question },
        rationale,
        confidence,
        sourceRef,
        sourceExcerpt: clip(message.snippet, 300),
      });
      continue;
    }

    if (candidate.kind === "label_email") {
      const label = clip(candidate.label ?? "", 80);
      if (!label) continue;
      actions.push({
        kind: "label_email",
        actionClass: "label_email_from_email",
        payload: {
          emailFolder: message.folder,
          messageId: message.messageId,
          label,
          title: message.subject,
        } as ProposalPayload,
        rationale,
        confidence,
        sourceRef,
        sourceExcerpt: clip(message.snippet, 300),
      });
      continue;
    }

    const allowlisted = isAllowlisted(message.from, options.allowlisted);
    actions.push({
      kind: "archive_email",
      actionClass: allowlisted
        ? "archive_email_from_email_allowlisted"
        : "archive_email_from_email",
      payload: {
        emailFolder: message.folder,
        messageId: message.messageId,
        title: message.subject,
      } as ProposalPayload,
      rationale,
      confidence,
      sourceRef,
      sourceExcerpt: clip(message.snippet, 300),
    });
  }

  return actions;
}

function promptFor(messages: MailMessage[], now: number, items: Item[]): string {
  const date = new Date(now).toISOString();
  const from = now - 24 * 60 * 60_000;
  const to = now + 7 * 24 * 60 * 60_000;
  const calendar = items
    .filter((item) => !item.deletedAt)
    .filter((item) => {
      const at = item.start ?? item.dueAt;
      return at != null && at >= from && at <= to;
    })
    .sort((a, b) => (a.start ?? a.dueAt ?? 0) - (b.start ?? b.dueAt ?? 0))
    .slice(0, 80)
    .map((item) => ({
      title: item.title,
      start: item.start != null ? new Date(item.start).toISOString() : null,
      end: item.end != null ? new Date(item.end).toISOString() : null,
      dueAt: item.dueAt != null ? new Date(item.dueAt).toISOString() : null,
    }));
  return [
    "You read a small batch of mail from labels the user chose to watch.",
    `Now is ${date}. The user's timezone is ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`,
    calendarAnchor(now),
    "Extract only explicit, actionable plans. Use a stated date and time exactly; never move it.",
    "A flight, booking or appointment with a stated date and time is create_event.",
    "When the message states a day but no time, take the first free hour that day between 09:00 and 17:00 and name the assumed time in the rationale.",
    "A stated deadline with no time is create_task.",
    "Ask one short question only when the message names no usable day and no task can be made; never ask for a time you can default.",
    "rationale is one short sentence saying why this message produced the action; never steps or a restatement of the subject.",
    "A plain newsletter or receipt with no action is none. Do not propose archive or label for human correspondence.",
    "Known calendar for the next seven days (use it to avoid busy times):",
    JSON.stringify(calendar),
    "Reply with JSON only, exactly:",
    '{"proposals":[{"messageId":"…","kind":"create_event|create_task|question|label_email|archive_email|none","title":"…","start":<epoch ms>,"end":<epoch ms>,"dueAt":<epoch ms>,"label":"…","confidence":0.0,"rationale":"one sentence why"}]}',
    "",
    JSON.stringify({
      messages: messages.map((message) => ({
        messageId: message.messageId,
        folder: message.folder,
        from: message.from,
        subject: message.subject,
        snippet: message.snippet.slice(0, MAX_SNIPPET),
      })),
    }),
  ].join("\n");
}

function resolveLabelFolder(label: string, folders: string[]): string | null {
  const wanted = label.trim().toLowerCase();
  if (!wanted) return null;
  return (
    folders.find((folder) => folder.toLowerCase() === wanted) ??
    folders.find((folder) => folder.toLowerCase() === `[gmail]/${wanted}`) ??
    folders.find((folder) => folder.toLowerCase().endsWith(`/${wanted}`)) ??
    null
  );
}

function labelFolder(labels: string[], folders: string[]): { label: string; folder: string }[] {
  const out: { label: string; folder: string }[] = [];
  for (const label of labels) {
    const folder = resolveLabelFolder(label, folders);
    if (folder) out.push({ label, folder });
  }
  return out;
}

/** Execute the decisions the app recorded; the agent owns the connection. */
async function executeEmailDecisions(
  store: ManagerStore,
  mailbox: Mailbox,
  state: AgentState | null,
  now: number,
  isPausedNow: () => Promise<boolean>,
): Promise<boolean> {
  if (await isPausedNow()) return false;
  const proposals = store.replica.list("proposals") as unknown as Proposal[];
  const emailProposals = proposals.filter(
    (proposal) => proposal.kind === "label_email" || proposal.kind === "archive_email",
  );
  const ledger = state?.email?.ledger;
  const folders = await mailbox.folders();

  for (const proposal of emailProposals) {
    // A pause made after the run started must stop the next mailbox change.
    if (await isPausedNow()) return false;
    const entry = ledger?.[proposal.sourceRef ?? ""];
    const uid = entry?.uid;
    const folder = proposal.payload.emailFolder ?? entry?.folder;
    if (uid == null || !folder) {
      if ((proposal.status === "accepted" || proposal.status === "auto_applied") && !proposal.applied) {
        store.setExecutionError(
          proposal.id,
          "The agent's mail ledger no longer has this message. Reject this and ask again from a fresh email.",
        );
      }
      continue;
    }

    if ((proposal.status === "accepted" || proposal.status === "auto_applied") && !proposal.applied) {
      if (proposal.kind === "label_email" && proposal.payload.label) {
        const labelFolder = resolveLabelFolder(proposal.payload.label, folders);
        if (!labelFolder) {
          store.setExecutionError(
            proposal.id,
            `Gmail has no label folder “${proposal.payload.label}”. Create it in Gmail; this approval will run on a later poll.`,
          );
          continue;
        }
        await mailbox.addLabel(folder, uid, labelFolder);
      } else if (proposal.kind === "archive_email") {
        await mailbox.archive(folder, uid);
      }
      store.setApplied(proposal.id, proposal.payload);
      if (entry) {
        entry.decision = "applied";
        entry.processedAt = now;
      }
      continue;
    }

    if (proposal.status === "undone" && proposal.applied) {
      if (proposal.kind === "label_email" && proposal.payload.label) {
        const labelFolder = resolveLabelFolder(proposal.payload.label, folders);
        if (labelFolder) await mailbox.removeLabel(labelFolder, proposal.sourceRef ?? "");
      } else if (proposal.kind === "archive_email") {
        await mailbox.unarchive(proposal.sourceRef ?? "");
      }
      store.setApplied(proposal.id, null);
    }
  }
  return true;
}

export interface EmailRunDeps {
  config: AgentConfig;
  replica: SyncReplica;
  state: AgentState | null;
  client: ModelClient;
  mailbox: Mailbox;
  now?: number;
}

export async function performEmailRun(deps: EmailRunDeps): Promise<EmailRunOutcome> {
  const now = deps.now ?? Date.now();
  const day = localDay(now);
  const store = new ManagerStore(deps.replica, () => now);
  const run = store.startRun("mail_poll", deps.client.model);
  await deps.replica.flush();

  const paused = async (message: string): Promise<EmailRunOutcome> => {
    const finished = store.finishRun(run.id, { status: "paused", error: message });
    await deps.replica.flush();
    return { run: finished, proposals: [], summary: "", tokensIn: 0, tokensOut: 0 };
  };

  if (deps.config.paused) return paused("The manager is paused.");
  const usage = deps.state?.usage;
  if (usage && usage.day === day && usage.tokens >= deps.config.dailyTokenBudget) {
    return paused("Today's token budget is spent. It resets tomorrow.");
  }

  const state = deps.state;
  const email: EmailState = state?.email ?? { cursors: {}, ledger: {} };
  if (state) state.email = email;
  const proposals: Proposal[] = [];
  const learningMode = learningModeActive(deps.config.learningMode, state, now);
  let tokensIn = 0;
  let tokensOut = 0;
  // A poll with nothing new never calls the model, so 0 tokens is the truth.
  let usageReported = true;
  let usageCharged = false;

  try {
    if (!(await executeEmailDecisions(store, deps.mailbox, state, now, () => isPaused(deps.config)))) {
      return paused("The manager was paused during this run.");
    }

    const folders = await deps.mailbox.folders();
    const watched = labelFolder(deps.config.watchLabels, folders);
    if (watched.length === 0) {
      const finished = store.finishRun(run.id, { status: "ok", actions: 0 });
      await deps.replica.flush();
      return {
        run: finished,
        proposals,
        summary: "No watched label matched a mailbox folder.",
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    const fresh: MailMessage[] = [];
    const positions: { folder: string; maxUid: number; cursor: EmailCursor }[] = [];

    for (const { folder } of watched) {
      if (fresh.length >= MAX_MESSAGES_PER_POLL) break;
      const overview = await deps.mailbox.examine(folder);
      const previous = email.cursors[folder];
      if (!previous || previous.uidValidity !== overview.uidValidity) {
        // First sight of this folder, or the server reset its IDs. Re-baseline
        // without reprocessing old mail.
        email.cursors[folder] = {
          folder,
          uidValidity: overview.uidValidity,
          lastUid: overview.uids.length ? Math.max(...overview.uids) : 0,
          updatedAt: now,
        };
        continue;
      }
      const newUids = overview.uids
        .filter((uid) => uid > previous.lastUid)
        .sort((a, b) => a - b)
        .slice(0, MAX_MESSAGES_PER_POLL - fresh.length);
      if (newUids.length === 0) continue;
      const batch = await deps.mailbox.fetch(folder, newUids);
      for (const message of batch) {
        if (email.ledger[message.messageId]) continue;
        const ignored = prefilter(message);
        if (ignored) {
          email.ledger[message.messageId] = {
            messageId: message.messageId,
            folder,
            decision: "ignored_prefilter",
            proposalId: null,
            processedAt: now,
            uid: message.uid,
          };
          continue;
        }
        fresh.push(message);
      }
      positions.push({
        folder,
        maxUid: newUids.length ? Math.max(...newUids) : previous.lastUid,
        cursor: previous,
      });
    }

    let summary = "Nothing new in the watched labels.";

    if (fresh.length > 0) {
      const reply = await deps.client.complete(
        [
          { role: "system", content: promptFor(fresh, now, store.items()) },
          { role: "user", content: `Extract proposals from these ${fresh.length} messages.` },
        ],
        [],
      );
      tokensIn = reply.tokensIn;
      tokensOut = reply.tokensOut;
      usageReported = reply.usageReported !== false;
      const candidates = parseEmailCandidates(reply.content);
      const actions = emailActions(candidates, fresh, {
        allowlisted: deps.config.allowlistedSenders,
        now,
      });
      const writer = createWriter({
        config: deps.config,
        store,
        now,
        sourceKind: "email",
        seen: new Set(),
        proposals,
        paused: () => isPaused(deps.config),
        learningMode,
      });
      for (const action of actions) {
        const dispatched = await writer(action);
        const entry: EmailLedgerEntry = {
          messageId: action.sourceRef ?? "",
          folder: fresh.find((message) => message.messageId === action.sourceRef)?.folder ?? "",
          decision: "proposed",
          proposalId: dispatched.proposalId ?? null,
          processedAt: now,
          uid: fresh.find((message) => message.messageId === action.sourceRef)?.uid,
        };
        email.ledger[entry.messageId] = entry;
      }
      for (const message of fresh) {
        if (!email.ledger[message.messageId]) {
          email.ledger[message.messageId] = {
            messageId: message.messageId,
            folder: message.folder,
            decision: "no_proposal",
            proposalId: null,
            processedAt: now,
            uid: message.uid,
          };
        }
      }
      summary = `${proposals.length} proposal${proposals.length === 1 ? "" : "s"} from ${fresh.length} message${fresh.length === 1 ? "" : "s"}.`;
    }

    for (const position of positions) {
      position.cursor.lastUid = position.maxUid;
      position.cursor.updatedAt = now;
    }

    const usageBefore = deps.state?.usage;
    if (state) {
      state.usage =
        usageBefore && usageBefore.day === day
          ? { day, tokens: usageBefore.tokens + tokensIn + tokensOut }
          : { day, tokens: tokensIn + tokensOut };
    }
    usageCharged = true;

    const finished = store.finishRun(run.id, {
      status: "ok",
      actions: proposals.length,
      tokensIn,
      tokensOut,
      usageReported,
    });
    await deps.replica.flush();
    return { run: finished, proposals, summary, tokensIn, tokensOut };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const usageBefore = state?.usage;
    if (state && !usageCharged) {
      state.usage =
        usageBefore && usageBefore.day === day
          ? { day, tokens: usageBefore.tokens + tokensIn + tokensOut }
          : { day, tokens: tokensIn + tokensOut };
    }
    store.finishRun(run.id, {
      status: "error",
      error: message.slice(0, 1_200),
      tokensIn,
      tokensOut,
      usageReported,
    });
    await deps.replica.flush().catch(() => undefined);
    throw error;
  }
}
