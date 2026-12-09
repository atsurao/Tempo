import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Archive,
  Brain,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clock,
  Inbox,
  ListPlus,
  Loader2,
  Mail,
  MessageCircleQuestion,
  PencilLine,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { useItems } from "../../db/hooks";
import { draftFromItem } from "../../lib/draft";
import { continueFromAnswer, type ContinuationResult } from "../../lib/manager/continue";
import { buildWeeklyReport } from "../../lib/manager/report";
import { editFieldsFor, editsFromFields } from "../../lib/manager/uiEdit";
import { describeRecurrenceShort } from "../../lib/recurrence";
import { messageOf } from "../../lib/sync/summary";
import { readSelectedSyncFolder } from "../../lib/sync/setup";
import {
  managerAsk,
  managerKickstart,
  managerQuickAdd,
  managerRuntime,
  saveManagerSettings,
  type ManagerCliResult,
  type ManagerRuntime,
} from "../../lib/desktop";

import {
  acceptProposal,
  answerQuestion,
  createPreference,
  decideEmailProposal,
  forgetPreference,
  rejectProposal,
  setPreferenceStatus,
  setTrustLevel,
  undoProposal,
} from "../../db/managerDb";
import {
  isWaitingOnUser,
  usePreferences,
  useProposals,
  useRunLog,
  useTrustRows,
} from "../../db/managerHooks";
import type {
  Preference,
  Proposal,
  ProposalKind,
  ProposalPayload,
  RunLog,
  SourceKind,
  TrustLevel,
  TrustRow,
} from "../../lib/manager/types";
import type { Item } from "../../types";
import { useUI, type ManagerTab } from "../../store/ui";
import { useSyncNow } from "../../hooks/useSyncNow";
import { Switch } from "../ui/Switch";

const TABS: { id: ManagerTab; label: string }[] = [
  { id: "queue", label: "Queue" },
  { id: "activity", label: "Activity" },
  { id: "ask", label: "Ask" },
  { id: "knowledge", label: "What it knows" },
  { id: "settings", label: "Settings" },
];

const QUEUE_ORDER: ProposalKind[] = [
  "question",
  "create_event",
  "create_task",
  "update_item",
  "complete_task",
  "delete_item",
  "add_preference",
  "label_email",
  "archive_email",
];

const KIND_LABEL: Record<ProposalKind, string> = {
  create_event: "New event",
  create_task: "New task",
  update_item: "Change",
  delete_item: "Delete",
  complete_task: "Complete",
  label_email: "Label mail",
  archive_email: "Archive mail",
  add_preference: "Preference",
  question: "Question",
};

const SOURCE_LABEL: Record<SourceKind, string> = {
  email: "Email",
  schedule_audit: "Scheduled",
  quick_add: "Quick add",
  user_ask: "Ask",
  manual: "Manual",
};

/** Old rows can still carry these labels; they are not reasons, so hide them. */
const LEGACY_RATIONALES = new Set([
  "Added from a direct request.",
  "Edited an existing item.",
  "Marked the task done.",
  "Needs an answer to continue.",
  "Remembered as a standing preference.",
]);

function usefulRationale(proposal: Proposal): string | null {
  const text = proposal.rationale?.trim();
  if (!text || LEGACY_RATIONALES.has(text)) return null;
  return text;
}

function kindIcon(kind: ProposalKind) {
  switch (kind) {
    case "create_event":
      return <CalendarPlus size={14} />;
    case "create_task":
      return <ListPlus size={14} />;
    case "update_item":
      return <PencilLine size={14} />;
    case "delete_item":
      return <Trash2 size={14} />;
    case "complete_task":
      return <CheckCircle2 size={14} />;
    case "label_email":
      return <Tag size={14} />;
    case "archive_email":
      return <Archive size={14} />;
    case "add_preference":
      return <Brain size={14} />;
    case "question":
      return <CircleHelp size={14} />;
  }
}

function when(ts: number | null | undefined, allDay = false): string {
  if (ts == null) return "";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(allDay ? {} : { hour: "numeric", minute: "2-digit" }),
  }).format(ts);
}

function timeAgo(ts: number): string {
  const minutes = Math.round((Date.now() - ts) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function humanAction(actionClass: string): string {
  return actionClass
    .replace(/_from_email/g, " · email")
    .replace(/_/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

/** Trust can only change the outcome for classes the policy can auto-apply. */
function canEarnAuto(actionClass: string): boolean {
  if (actionClass.includes("recurring")) return false;
  return (
    actionClass.startsWith("create_event") ||
    actionClass.startsWith("create_task") ||
    actionClass.endsWith("_allowlisted")
  );
}

function isEmailKind(kind: ProposalKind): boolean {
  return kind === "label_email" || kind === "archive_email";
}

function proposalTitle(proposal: Proposal, items: Item[]): string {
  const payload = proposal.applied ?? proposal.payload;
  if (proposal.kind === "question") return payload.question ?? "A question";
  if (proposal.kind === "add_preference") return payload.statement ?? "A preference";
  if (payload.title) return payload.title;
  if (payload.targetId) {
    const target = items.find((item) => item.id === payload.targetId);
    if (target) return target.title || "Untitled";
  }
  return KIND_LABEL[proposal.kind];
}

function proposalMeta(proposal: Proposal, items: Item[]): string[] {
  const payload = proposal.applied ?? proposal.payload;
  const meta: string[] = [];
  if (payload.targetId && proposal.kind !== "create_event" && proposal.kind !== "create_task") {
    const target = items.find((item) => item.id === payload.targetId);
    if (target) meta.push(target.title || "Untitled");
  }
  if (proposal.kind === "archive_email") meta.push(payload.emailFolder || "Inbox");
  else if (proposal.kind === "label_email") meta.push(payload.label ?? "No label");
  else if (payload.start != null) {
    meta.push(when(payload.start, payload.allDay));
    if (payload.end != null && payload.end > payload.start) {
      meta.push(when(payload.end, payload.allDay));
    }
  } else if (payload.dueAt != null) {
    meta.push(`Due ${when(payload.dueAt, payload.dueAllDay)}`);
  }
  if (payload.recurrence?.rrule) {
    meta.push(`Repeats ${describeRecurrenceShort(payload.recurrence.rrule)}`);
  }
  if (payload.location) meta.push(payload.location);
  return meta;
}

/** Planning and guessing both fail; the card says which in one line. */
function useManagerAction(toast: (message: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, action: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await action();
      if (done) toast(done);
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

function Confidence({ value }: { value: number }) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span className="manager-confidence" title={`${percent}% confidence`}>
      {percent}%
    </span>
  );
}

function SourceBadge({ proposal }: { proposal: Proposal }) {
  return (
    <span className="manager-source" title={proposal.sourceRef ?? undefined}>
      {proposal.sourceKind === "email" ? <Mail size={10} /> : <Sparkles size={10} />}
      {SOURCE_LABEL[proposal.sourceKind]}
    </span>
  );
}

function ProposalCard({
  proposal,
  items,
  folder,
}: {
  proposal: Proposal;
  items: Item[];
  folder: string | null;
}) {
  const toast = useUI((s) => s.toast);
  const { busy, run } = useManagerAction(toast);
  const { sync } = useSyncNow();
  const [editing, setEditing] = useState(false);
  const payload = proposal.payload;
  const target = payload.targetId
    ? items.find((item) => item.id === payload.targetId)
    : undefined;
  const [initial, setInitial] = useState(() => editFieldsFor(proposal, target));
  const [fields, setFields] = useState(initial);
  const [answer, setAnswer] = useState("");

  // Live queries start empty. When the target item arrives, prefill unless the
  // person has already typed, so a move proposal cannot open with a blank title.
  useEffect(() => {
    const next = editFieldsFor(proposal, target);
    setInitial(next);
    setFields((previous) => (previous === initial ? next : previous));
  }, [proposal, target?.id]);
  const meta = proposalMeta(proposal, items);
  const why = usefulRationale(proposal);
  const editableKind =
    proposal.kind === "create_event" ||
    proposal.kind === "create_task" ||
    proposal.kind === "update_item";

  const accept = (edits?: ProposalPayload) =>
    run(
      "accept",
      async () => {
        if (isEmailKind(proposal.kind)) {
          await decideEmailProposal(proposal.id, "accepted");
        } else {
          await acceptProposal(proposal.id, edits);
        }
        setEditing(false);
      },
      isEmailKind(proposal.kind)
        ? "Approved. The next manager run will do it."
        : "Added to your workspace.",
    );

  const saveEdits = () => void accept(editsFromFields(proposal.kind, initial, fields));

  /**
   * A question ends its run, so answering has to start the next one. The card
   * stays up, with the answer in place, while that run works: the answer is
   * only marked accepted once the run succeeds, so a failure can be retried
   * here instead of leaving a dead card behind.
   */
  const answerWith = (value: string) =>
    run("answer", async () => {
      let outcome: ContinuationResult;
      try {
        outcome = await continueFromAnswer({
          question: proposal.payload.question ?? proposal.payload.title ?? "A question",
          answer: value,
          original: proposal.sourceExcerpt,
          folder,
        });
      } catch (error) {
        // A run that threw may have recorded proposals before it failed. Pull
        // them in before offering the retry so the work is not invisible.
        await sync();
        toast(`Could not continue from your answer: ${messageOf(error)}`);
        return;
      }

      if (outcome.status === "not-configured" || outcome.status === "paused") {
        // Keep the card: once the model or the paused state is fixed, the same
        // typed answer can be sent again without starting over.
        toast(outcome.message);
        return;
      }

      await answerQuestion(proposal.id, value);
      toast(
        outcome.status === "needs-desktop"
          ? `Answer saved. ${outcome.message}`
          : outcome.message,
      );
      setAnswer("");
      if (outcome.status === "continued") await sync();
    });

  const always = () =>
    run(
      "always",
      async () => {
        await setTrustLevel(proposal.actionClass, "auto");
        if (isEmailKind(proposal.kind)) await decideEmailProposal(proposal.id, "accepted");
        else await acceptProposal(proposal.id);
      },
      "This kind can apply itself from now on.",
    );

  return (
    <article className="manager-card" data-kind={proposal.kind}>
      <header className="manager-card-head">
        <span className="manager-kind">
          {kindIcon(proposal.kind)}
          {KIND_LABEL[proposal.kind]}
        </span>
        <Confidence value={proposal.confidence} />
        <SourceBadge proposal={proposal} />
        <span className="spacer" />
        <span className="manager-time">{timeAgo(proposal.createdAt)}</span>
      </header>

      <div className="manager-card-title">{proposalTitle(proposal, items)}</div>
      {meta.length > 0 && (
        <div className="manager-card-meta">
          <Clock size={11} />
          {meta.join(" · ")}
        </div>
      )}
      {why && <p className="manager-card-why">{why}</p>}
      {proposal.sourceExcerpt && (
        <div className="manager-source-quote">“{proposal.sourceExcerpt}”</div>
      )}
      {(proposal.payload.recurrence?.rrule || target?.recurrence?.rrule) && (
        <div className="faint manager-setting-hint">
          Repeats{" "}
          {describeRecurrenceShort(
            proposal.payload.recurrence?.rrule ?? target?.recurrence?.rrule,
          )}
          . Accepting adds the whole series; edit the rule later in the calendar.
        </div>
      )}

      {proposal.kind === "question" && (
        <div className="manager-question">
          {payload.options?.length ? (
            <div className="manager-options">
              {payload.options.map((option) => (
                <button
                  key={option}
                  className="manager-chip"
                  disabled={busy !== null}
                  onClick={() => answerWith(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <div className="manager-answer-row">
            <input
              className="manager-input"
              value={answer}
              placeholder="Or answer in your own words"
              disabled={busy !== null}
              onChange={(event) => setAnswer(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && answer.trim() && busy === null) {
                  void answerWith(answer.trim());
                }
              }}
            />
            <button
              className="btn"
              disabled={!answer.trim() || busy !== null}
              onClick={() => void answerWith(answer.trim())}
            >
              {busy === "answer" ? <Loader2 size={12} className="spin" /> : null}
              Answer
            </button>
          </div>
          {busy === "answer" && (
            <div className="manager-note manager-answer-busy">
              <Loader2 size={11} className="spin" /> Continuing from your answer…
            </div>
          )}
        </div>
      )}

      {editing && editableKind && (
        <div className="manager-edit">
          <label className="manager-field">
            <span>Title</span>
            <input
              className="manager-input"
              value={fields.title}
              onChange={(event) => setFields({ ...fields, title: event.target.value })}
            />
          </label>
          <div className="manager-field-row">
            <label className="manager-field">
              <span>{proposal.kind === "create_task" ? "Start (optional)" : "Starts"}</span>
              <input
                className="manager-input"
                type="datetime-local"
                value={fields.start}
                onChange={(event) => setFields({ ...fields, start: event.target.value })}
              />
            </label>
            <label className="manager-field">
              <span>{proposal.kind === "create_task" ? "Due" : "Ends"}</span>
              <input
                className="manager-input"
                type="datetime-local"
                value={proposal.kind === "create_task" ? fields.due : fields.end}
                onChange={(event) =>
                  setFields({
                    ...fields,
                    ...(proposal.kind === "create_task"
                      ? { due: event.target.value }
                      : { end: event.target.value }),
                  })
                }
              />
            </label>
          </div>
          <label className="manager-field">
            <span>Location</span>
            <input
              className="manager-input"
              value={fields.location}
              onChange={(event) => setFields({ ...fields, location: event.target.value })}
            />
          </label>
        </div>
      )}

      {editing && proposal.kind === "add_preference" && (
        <div className="manager-edit">
          <label className="manager-field">
            <span>Make it read</span>
            <input
              className="manager-input"
              value={fields.statement}
              onChange={(event) => setFields({ ...fields, statement: event.target.value })}
            />
          </label>
        </div>
      )}

      <footer className="manager-card-actions">
        {proposal.kind !== "question" && (
          <button
            className="btn primary"
            disabled={busy !== null}
            onClick={() => (editing ? saveEdits() : void accept())}
          >
            {busy === "accept" ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
            {editing ? "Save and accept" : "Accept"}
          </button>
        )}
        {editableKind && !editing && (
          <button className="btn" onClick={() => setEditing(true)}>
            <PencilLine size={12} /> Edit
          </button>
        )}
        {proposal.kind === "add_preference" && !editing && (
          <button className="btn" onClick={() => setEditing(true)}>
            <PencilLine size={12} /> Reword
          </button>
        )}
        {editing && (
          <button className="btn ghost" onClick={() => setEditing(false)}>
            Cancel
          </button>
        )}
        {!isEmailKind(proposal.kind) && canEarnAuto(proposal.actionClass) && (
          <button className="btn ghost" disabled={busy !== null} onClick={() => void always()}>
            <ShieldCheck size={12} /> Always this kind
          </button>
        )}
        <button
          className="btn ghost"
          disabled={busy !== null}
          onClick={() => void run("reject", () => rejectProposal(proposal.id), "Dismissed.")}
        >
          <X size={12} /> Dismiss
        </button>
      </footer>
    </article>
  );
}

function QuickAdd({ folder, onDone }: { folder: string | null; onDone: () => Promise<void> }) {
  const toast = useUI((s) => s.toast);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const result = await managerQuickAdd(text.trim(), folder ?? "");
      if (!result) {
        toast("Quick add with the manager needs the desktop app.");
        return;
      }
      if (result.status === "not-configured") {
        toast(result.message ?? "Add a model key first, in Manager → Settings.");
        return;
      }
      const applied = result.proposals?.filter((p) => p.status === "auto_applied").length ?? 0;
      const pending = (result.proposals?.length ?? 0) - applied;
      toast(
        result.summary ||
          (applied > 0
            ? `Added ${applied} item${applied === 1 ? "" : "s"}.`
            : `${pending} proposal${pending === 1 ? "" : "s"} waiting for you.`),
      );
      setText("");
      await onDone();
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="manager-quick">
      <Wand2 size={14} />
      <input
        className="manager-input"
        value={text}
        placeholder="Tell the manager what changed — “dentist tuesday 9am”"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit();
        }}
        disabled={busy}
      />
      <button className="btn" disabled={busy || !text.trim()} onClick={() => void submit()}>
        {busy ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
        Add
      </button>
    </div>
  );
}

function QueueTab({ runtime, refreshRuntime }: { runtime: ManagerRuntime | null; refreshRuntime: () => void }) {
  const proposals = useProposals();
  const items = useItems();
  const { sync } = useSyncNow();
  const pending = proposals.filter(isWaitingOnUser);
  const [folder, setFolder] = useState<string | null>(runtime?.folder ?? null);

  useEffect(() => {
    if (runtime?.folder) {
      setFolder(runtime.folder);
      return;
    }
    void readSelectedSyncFolder()
      .then((chosen) => setFolder(chosen ?? null))
      .catch(() => setFolder(null));
  }, [runtime?.folder]);

  const after = async () => {
    await sync();
    refreshRuntime();
  };

  return (
    <div className="manager-pane">
      {runtime && !runtime.configured ? (
        <div className="manager-setup">
          <Sparkles size={16} />
          <div>
            <strong>The manager is dormant until it has a model.</strong>
            <p>
              Add <code>TEMPO_AI_BASE_URL</code>, <code>TEMPO_AI_MODEL</code> and{" "}
              <code>TEMPO_AI_API_KEY</code> to <code>{runtime.envPath}</code>, or store the key
              with <code>security add-generic-password</code>. Nothing runs without them.
            </p>
          </div>
        </div>
      ) : (
        <>
          <QuickAdd folder={folder} onDone={after} />
          {!folder && (
            <div className="manager-note">
              Quick add needs file sync: choose a folder in Settings → Sync so the manager can
              read the same workspace.
            </div>
          )}
        </>
      )}

      {pending.length === 0 ? (
        <div className="manager-empty">
          <Inbox size={18} />
          <strong>Nothing waiting.</strong>
          <span>The manager guesses the best option from your calendar and asks at most one question.</span>
        </div>
      ) : (
        QUEUE_ORDER.map((kind) => {
          const group = pending.filter((proposal) => proposal.kind === kind);
          if (group.length === 0) return null;
          return (
            <section className="manager-group" key={kind}>
              <h3 className="manager-group-title">
                {kindIcon(kind)}
                {KIND_LABEL[kind]}
                <span className="manager-count">{group.length}</span>
              </h3>
              {group.map((proposal) => (
                <ProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  items={items}
                  folder={folder}
                />
              ))}
            </section>
          );
        })
      )}
    </div>
  );
}

const STATUS_LABEL: Record<Proposal["status"], string> = {
  pending: "Waiting",
  auto_applied: "Applied itself",
  accepted: "Accepted",
  rejected: "Dismissed",
  undone: "Undone",
  superseded: "Superseded",
};

function formatTokens(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

const RUN_INTERRUPTED_AFTER = 30 * 60_000;

/** One display state for Activity and Settings, so a killed run cannot say "ok". */
function runState(run: RunLog): string {
  if (run.endedAt != null) return run.status;
  return Date.now() - run.startedAt > RUN_INTERRUPTED_AFTER ? "interrupted" : "running";
}

function runDuration(run: RunLog): string {
  const state = runState(run);
  const endedAt = run.endedAt ?? (state === "interrupted" ? Date.now() : null);
  if (endedAt == null) return "still running";
  const seconds = Math.max(0, Math.round((endedAt - run.startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function runUsage(run: RunLog): { summary: string; detail: string } {
  const state = runState(run);
  const total = run.tokensIn + run.tokensOut;
  const counts = `${formatTokens(run.tokensIn)} in · ${formatTokens(run.tokensOut)} out`;
  if (state === "interrupted") {
    return { summary: "usage unavailable", detail: "Usage was not recorded" };
  }
  if (state === "running") return { summary: "usage pending", detail: "Usage pending" };
  if (run.status === "error") {
    return total > 0
      ? { summary: `${formatTokens(total)} tokens recorded`, detail: `${counts} (partial)` }
      : { summary: "usage unavailable", detail: "The provider did not return usage" };
  }
  // A 200 without a usage block is not the same as a real zero.
  if (run.usageReported === false) {
    return total > 0
      ? { summary: `${formatTokens(total)} tokens recorded`, detail: `${counts} (partial)` }
      : { summary: "usage unavailable", detail: "The provider did not return usage" };
  }
  return { summary: `${formatTokens(total)} tokens`, detail: counts };
}

function RunRow({ run }: { run: RunLog }) {
  const failed = run.status === "error";
  const status = runState(run);
  const interrupted = status === "interrupted";
  const usage = runUsage(run);

  return (
    <details className="manager-run" data-status={status}>
      <summary>
        <span className="manager-run-trigger">{run.trigger.replace("_", " ")}</span>
        <span className="manager-run-time">{timeAgo(run.startedAt)}</span>
        <span className="spacer" />
        <span className="faint">
          {run.actions} {run.actions === 1 ? "write" : "writes"} · {usage.summary}
        </span>
        <span className="manager-run-status">{status}</span>
        <ChevronRight size={12} className="manager-run-chevron" aria-hidden />
      </summary>
      <div className="manager-run-detail">
        {run.error ? (
          <p className={failed ? "manager-run-error" : "manager-run-note"}>{run.error}</p>
        ) : failed ? (
          <p className="manager-run-error">
            This run failed without recording a message. Run it again to see what the model says.
          </p>
        ) : interrupted ? (
          <p className="manager-run-note">
            This run never finished. Tempo or the background agent was likely stopped before it
            could record an error or its usage.
          </p>
        ) : null}
        <div className="manager-run-meta">
          <span>{new Date(run.startedAt).toLocaleString()}</span>
          <span>{run.model || "No model recorded"}</span>
          <span>{usage.detail}</span>
          <span>{runDuration(run)}</span>
        </div>
      </div>
    </details>
  );
}

function WeeklyReport({ proposals, runs }: { proposals: Proposal[]; runs: RunLog[] }) {
  const report = useMemo(
    () => buildWeeklyReport(proposals, runs, Date.now()),
    [proposals, runs],
  );
  const wrong = report.undone + report.dismissed + report.corrected;
  if (report.filed === 0 && report.waiting === 0 && report.runs === 0) return null;

  return (
    <section className="manager-report" aria-label="Last seven days">
      <div className="manager-report-head">
        <span className="manager-report-title">Last 7 days</span>
        <span className="faint">
          {report.filed} filed · {report.waiting} waiting
        </span>
      </div>
      <div className="manager-report-stats">
        <div className="manager-report-stat">
          <strong>{report.autoApplied}</strong>
          <span>auto-applied</span>
        </div>
        <div className="manager-report-stat">
          <strong>{report.accepted}</strong>
          <span>approved</span>
        </div>
        <div className="manager-report-stat">
          <strong>{wrong}</strong>
          <span>undone, dismissed or corrected</span>
        </div>
        <div className="manager-report-stat">
          <strong>{formatTokens(report.tokens)}</strong>
          <span>tokens · {formatTokens(report.tokensPerDay)}/day</span>
        </div>
      </div>
      {wrong > 0 && (
        <details className="manager-report-details">
          <summary>What it got wrong</summary>
          <div className="manager-report-rows">
            {report.actions
              .filter((row) => row.undone + row.dismissed + row.corrected > 0)
              .map((row) => (
                <div className="manager-report-row" key={row.actionClass}>
                  <span>{humanAction(row.actionClass)}</span>
                  <span className="faint">
                    {[
                      row.undone ? `${row.undone} undone` : "",
                      row.dismissed ? `${row.dismissed} dismissed` : "",
                      row.corrected ? `${row.corrected} corrected` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
              ))}
          </div>
        </details>
      )}
      {report.failedRuns > 0 && (
        <div className="manager-report-foot faint">
          {report.failedRuns} {report.failedRuns === 1 ? "run" : "runs"} failed or hit a cap.
        </div>
      )}
    </section>
  );
}

function ActivityTab() {
  const proposals = useProposals();
  const items = useItems();
  const openEdit = useUI((s) => s.openEdit);
  const setManagerOpen = useUI((s) => s.setManagerOpen);
  const [runLimit, setRunLimit] = useState(20);
  const runs = useRunLog(200);
  const shownRuns = runs.slice(0, runLimit);
  const toast = useUI((s) => s.toast);
  const { busy, run } = useManagerAction(toast);
  const [filter, setFilter] = useState<"all" | Proposal["status"]>("all");
  const decided = proposals.filter((proposal) => !isWaitingOnUser(proposal));
  const shown = (filter === "all" ? decided : decided.filter((p) => p.status === filter)).slice(
    0,
    80,
  );

  const undo = (proposal: Proposal) =>
    run(
      `undo:${proposal.id}`,
      async () => {
        if (isEmailKind(proposal.kind)) await decideEmailProposal(proposal.id, "undone");
        else await undoProposal(proposal.id);
      },
      "Put back the way it was.",
    );

  return (
    <div className="manager-pane">
      <WeeklyReport proposals={proposals} runs={runs} />
      <div className="manager-filters">
        {(["all", "auto_applied", "accepted", "rejected", "undone"] as const).map((value) => (
          <button
            key={value}
            className="manager-filter"
            data-active={filter === value}
            onClick={() => setFilter(value)}
          >
            {value === "all" ? "Everything" : STATUS_LABEL[value]}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="manager-empty">
          <Activity size={18} />
          <strong>No activity yet.</strong>
          <span>Every proposal the manager makes or applies appears here.</span>
        </div>
      ) : (
        <div className="manager-list">
          {shown.map((proposal) => {
            const undoable =
              (proposal.status === "auto_applied" || proposal.status === "accepted") &&
              proposal.correctedAt == null &&
              proposal.decidedAt != null &&
              Date.now() - proposal.decidedAt < 7 * 24 * 3_600_000;
            const why = usefulRationale(proposal);
            const correctable =
              (proposal.status === "auto_applied" || proposal.status === "accepted") &&
              ["create_event", "create_task", "update_item", "complete_task"].includes(
                proposal.kind,
              )
                ? items.find(
                    (item) =>
                      item.id ===
                      (proposal.undoPayload?.created[0] ?? proposal.payload.targetId),
                  )
                : undefined;
            return (
              <div
                className="manager-row"
                key={proposal.id}
                data-has-why={Boolean(why)}
              >
                <span className="manager-row-icon">{kindIcon(proposal.kind)}</span>
                <div className="manager-row-main">
                  <div className="manager-row-title">{proposalTitle(proposal, items)}</div>
                  <div className="faint manager-row-sub">
                    {STATUS_LABEL[proposal.status]}
                    {proposal.correctedAt ? " · Corrected" : ""}
                    {proposal.decidedAt ? ` · ${timeAgo(proposal.decidedAt)}` : ""} ·{" "}
                    {SOURCE_LABEL[proposal.sourceKind]}
                  </div>
                  {why && (
                    <div className="manager-row-why">
                      <span className="manager-row-why-label">Why</span>
                      {why}
                    </div>
                  )}
                  {proposal.payload.executionError && (
                    <div className="manager-row-error">{proposal.payload.executionError}</div>
                  )}
                </div>
                {(correctable || undoable) && (
                  <div className="manager-row-actions">
                    {correctable && (
                      <button
                        className="btn ghost"
                        disabled={busy !== null}
                        onClick={() => {
                          // The editor sheet sits below the manager overlay; close
                          // Manager first so the correction is actually reachable.
                          setManagerOpen(false);
                          openEdit(
                            correctable.id,
                            draftFromItem(correctable),
                            undefined,
                            { proposalId: proposal.id },
                          );
                        }}
                      >
                        <PencilLine size={12} /> Correct
                      </button>
                    )}
                    {undoable && (
                      <button
                        className="btn ghost"
                        disabled={busy !== null}
                        onClick={() => void undo(proposal)}
                      >
                        <Undo2 size={12} /> Undo
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <h3 className="manager-group-title">
        <RefreshCw size={13} /> Runs
      </h3>
      {runs.length === 0 ? (
        <div className="manager-note">No runs recorded on this device yet.</div>
      ) : (
        <>
          <div className="manager-run-list">
            {shownRuns.map((entry) => (
              <RunRow key={entry.id} run={entry} />
            ))}
          </div>
          {shownRuns.length < runs.length && runLimit < 200 && (
            <button
              className="btn ghost manager-run-more"
              onClick={() => setRunLimit(200)}
            >
              Show older runs
            </button>
          )}
        </>
      )}
    </div>
  );
}

function AskTab({ runtime }: { runtime: ManagerRuntime | null }) {
  const toast = useUI((s) => s.toast);
  const openEdit = useUI((s) => s.openEdit);
  const draft = useUI((s) => s.managerAskDraft);
  const setDraft = useUI((s) => s.setManagerAskDraft);
  const items = useItems();
  const { sync } = useSyncNow();
  const [question, setQuestion] = useState(draft);
  const [answer, setAnswer] = useState<ManagerCliResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [folder, setFolder] = useState<string | null>(runtime?.folder ?? null);

  useEffect(() => {
    if (draft) {
      setQuestion(draft);
      setDraft("");
    }
  }, [draft, setDraft]);

  useEffect(() => {
    if (runtime?.folder) {
      setFolder(runtime.folder);
      return;
    }
    void readSelectedSyncFolder()
      .then((chosen) => setFolder(chosen ?? null))
      .catch(() => setFolder(null));
  }, [runtime?.folder]);

  const ask = async () => {
    if (!question.trim()) return;
    setBusy(true);
    try {
      const result = await managerAsk(question.trim(), folder ?? "");
      if (!result) {
        toast("Ask needs the desktop app.");
        return;
      }
      if (result.status === "not-configured") {
        toast(result.message ?? "Add a model key first, in Manager → Settings.");
        return;
      }
      setAnswer(result);
      void sync();
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const citation = (id: string) => {
    const item = items.find((row) => row.id === id);
    if (!item) return null;
    return (
      <button
        key={id}
        className="manager-citation"
        onClick={() => openEdit(item.id, draftFromItem(item))}
      >
        {item.title || "Untitled"}
        <ChevronMini />
      </button>
    );
  };

  return (
    <div className="manager-pane">
      <div className="manager-ask">
        <MessageCircleQuestion size={16} />
        <div className="manager-ask-copy">
          <strong>Ask about your week.</strong>
          <span className="faint">
            One question, one answer. It reads your schedule and tasks, never your mail, and it
            cannot change anything.
          </span>
        </div>
      </div>

      <div className="manager-ask-row">
        <input
          className="manager-input"
          value={question}
          placeholder="when am I free for 90 minutes this week?"
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void ask();
          }}
          disabled={busy}
        />
        <button className="btn primary" disabled={busy || !question.trim()} onClick={() => void ask()}>
          {busy ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
          Ask
        </button>
      </div>

      {answer && (
        <div className="manager-answer" data-status={answer.status}>
          <div className="manager-answer-text">{answer.answer}</div>
          {answer.citations?.length ? (
            <div className="manager-citations">
              <span className="faint">From</span>
              {answer.citations.map((row) => citation(row.id))}
            </div>
          ) : null}
          {answer.run?.status === "paused" && (
            <div className="manager-note">The question budget resets tomorrow.</div>
          )}
        </div>
      )}
    </div>
  );
}

function ChevronMini() {
  return <span aria-hidden className="manager-citation-arrow">›</span>;
}

function KnowledgeTab() {
  const toast = useUI((s) => s.toast);
  const openEdit = useUI((s) => s.openEdit);
  const preferences = usePreferences();
  const trust = useTrustRows();
  const proposals = useProposals();
  const items = useItems();
  const [statement, setStatement] = useState("");
  const { busy, run } = useManagerAction(toast);

  const proposed = preferences.filter((row) => row.status === "proposed");
  const active = preferences.filter((row) => row.status === "active");
  const rejected = preferences.filter((row) => row.status === "rejected");

  return (
    <div className="manager-pane">
      <h3 className="manager-group-title">
        <Brain size={13} /> Preferences
      </h3>
      <p className="manager-blurb">
        What it has learned from your edits. Active ones are written into every prompt.
      </p>

      {proposed.length > 0 && (
        <div className="manager-suggestions">
          {proposed.map((preference) => (
            <PreferenceCard
              key={preference.id}
              preference={preference}
              busy={busy}
              onAccept={() =>
                run(
                  `pref:${preference.id}`,
                  () => setPreferenceStatus(preference.id, "active"),
                  "Remembered.",
                )
              }
              onReject={() =>
                run(
                  `pref:${preference.id}`,
                  () => setPreferenceStatus(preference.id, "rejected"),
                  "Left out.",
                )
              }
            />
          ))}
        </div>
      )}

      {active.length > 0 ? (
        <div className="manager-list">
          {active.map((preference) => (
            <div className="manager-row" key={preference.id}>
              <span className="manager-row-icon">
                <Check size={13} />
              </span>
              <div className="manager-row-main">
                <div className="manager-row-title">{preference.statement}</div>
                <div className="faint manager-row-sub">
                  {preference.origin === "user" ? "You set this" : `${preference.evidenceCount} edits`}
                </div>
                {preference.evidenceProposalIds.length > 0 && (
                  <details className="manager-evidence">
                    <summary>From {preference.evidenceProposalIds.length} edits</summary>
                    {preference.evidenceProposalIds.map((id) => {
                      const source = proposals.find((proposal) => proposal.id === id);
                      if (!source) return null;
                      const itemId =
                        source.undoPayload?.created[0] ?? source.payload.targetId ?? null;
                      const item = itemId
                        ? items.find((row) => row.id === itemId)
                        : undefined;
                      return (
                        <button
                          key={id}
                          className="manager-evidence-row"
                          disabled={!item}
                          onClick={() => {
                            if (item) openEdit(item.id, draftFromItem(item));
                          }}
                        >
                          <span>{proposalTitle(source, items)}</span>
                          <span className="faint">{timeAgo(source.createdAt)}</span>
                        </button>
                      );
                    })}
                  </details>
                )}
              </div>
              <button
                className="btn ghost"
                disabled={busy !== null}
                onClick={() =>
                  run(
                    `forget:${preference.id}`,
                    () => forgetPreference(preference.id),
                    "Forgotten.",
                  )
                }
              >
                Forget
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="manager-note">No standing preferences yet.</div>
      )}

      <div className="manager-add-pref">
        <input
          className="manager-input"
          value={statement}
          placeholder="Something it should remember — “no meetings before 9”"
          onChange={(event) => setStatement(event.target.value)}
        />
        <button
          className="btn"
          disabled={!statement.trim() || busy !== null}
          onClick={() => {
            const text = statement.trim();
            void run(
              "add-pref",
              () =>
                createPreference({
                  domain: "other",
                  statement: text,
                  origin: "user",
                  status: "active",
                }),
              "Remembered.",
            ).then(() => setStatement(""));
          }}
        >
          Remember
        </button>
      </div>

      {rejected.length > 0 && (
        <details className="manager-details">
          <summary>{rejected.length} forgotten</summary>
          <p className="faint">
            Forgotten preferences keep a marker so the same suggestion cannot come back from old
            edits.
          </p>
        </details>
      )}

      <h3 className="manager-group-title">
        <ShieldCheck size={13} /> Trust
      </h3>
      <p className="manager-blurb">
        What may run without asking. New classes start on Ask and earn Auto after five clean
        accepts; any dismissal sends them back.
      </p>
      {trust.length === 0 ? (
        <div className="manager-note">
          Nothing has earned trust yet. Every change will wait in the queue.
        </div>
      ) : (
        <div className="manager-trust">
          {trust.map((row) => (
            <TrustCard
              key={row.id}
              row={row}
              onLevel={(level) =>
                run(
                  `trust:${row.id}:${level}`,
                  () => setTrustLevel(row.actionClass, level),
                  level === "never"
                    ? "This kind will always wait for you."
                    : level === "auto"
                      ? "This kind can apply itself."
                      : "This kind will ask first.",
                )
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PreferenceCard({
  preference,
  busy,
  onAccept,
  onReject,
}: {
  preference: Preference;
  busy: string | null;
  onAccept: () => void;
  onReject: () => void;
}) {
  return (
    <div className="manager-suggestion">
      <div>
        <div className="manager-row-title">{preference.statement}</div>
        <div className="faint manager-row-sub">
          Seen in {preference.evidenceCount} edits
        </div>
      </div>
      <div className="manager-suggestion-actions">
        <button className="btn primary" disabled={busy !== null} onClick={onAccept}>
          <Check size={12} /> Remember
        </button>
        <button className="btn ghost" disabled={busy !== null} onClick={onReject}>
          One-off
        </button>
      </div>
    </div>
  );
}

function TrustCard({ row, onLevel }: { row: TrustRow; onLevel: (level: TrustLevel) => void }) {
  return (
    <div className="manager-trust-row">
      <div className="manager-trust-main">
        <div className="manager-row-title">{humanAction(row.actionClass)}</div>
        <div className="faint manager-row-sub">
          {row.accepts} accepted · {row.edits} edited · {row.rejects} dismissed
          {row.level === "ask" && row.asksRemaining > 0
            ? ` · ${row.asksRemaining} more clean accepts to Auto`
            : ""}
        </div>
      </div>
      <div className="manager-seg" role="group" aria-label="Trust level">
        {(["ask", "auto", "never"] as const).map((level) => (
          <button
            key={level}
            data-active={row.level === level}
            disabled={level === "auto" && !canEarnAuto(row.actionClass)}
            title={
              level === "auto" && !canEarnAuto(row.actionClass)
                ? "Policy keeps this class on Ask: it changes or removes something you made."
                : undefined
            }
            onClick={() => onLevel(level)}
          >
            {level === "ask" ? "Ask" : level === "auto" ? "Auto" : "Never"}
          </button>
        ))}
      </div>
    </div>
  );
}

function SettingsTab({
  runtime,
  refreshRuntime,
}: {
  runtime: ManagerRuntime | null;
  refreshRuntime: () => void;
}) {
  const toast = useUI((s) => s.toast);
  const runs = useRunLog(50);
  const [form, setForm] = useState({
    paused: false,
    learningMode: true,
    watchLabels: "",
    dailyTokenBudget: 150000,
    askDailyBudget: 30000,
    maxWritesPerRun: 10,
    quietHours: "22:00-08:00",
    emailEnabled: false,
    agentCliPath: "",
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!runtime) return;
    setForm({
      paused: runtime.paused,
      learningMode: runtime.learningMode,
      watchLabels: runtime.watchLabels.join(", "),
      dailyTokenBudget: runtime.dailyTokenBudget,
      askDailyBudget: runtime.askDailyBudget,
      maxWritesPerRun: runtime.maxWritesPerRun,
      quietHours: runtime.quietHours,
      emailEnabled: runtime.emailEnabled,
      agentCliPath: runtime.cliSetting,
    });
  }, [runtime]);

  const dayStart = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }, []);
  const spentToday = runs
    .filter((run) => run.startedAt >= dayStart)
    .reduce((sum, run) => sum + run.tokensIn + run.tokensOut, 0);
  const lastRun = runs[0];

  const save = async () => {
    setBusy(true);
    try {
      await saveManagerSettings({
        paused: form.paused,
        learningMode: form.learningMode,
        watchLabels: form.watchLabels
          .split(",")
          .map((label) => label.trim())
          .filter(Boolean),
        dailyTokenBudget: Math.max(1000, Math.round(form.dailyTokenBudget)),
        askDailyBudget: Math.max(0, Math.round(form.askDailyBudget)),
        maxWritesPerRun: Math.min(50, Math.max(1, Math.round(form.maxWritesPerRun))),
        quietHours: form.quietHours,
        emailEnabled: form.emailEnabled,
        agentCliPath: form.agentCliPath.trim(),
      });
      refreshRuntime();
      toast("Manager settings saved.");
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    try {
      const result = await managerKickstart();
      if (!result) {
        toast("Run now needs the desktop app.");
        return;
      }
      toast(result.message);
      if (result.ok) window.setTimeout(refreshRuntime, 1500);
    } catch (error) {
      toast(messageOf(error));
    }
  };

  if (!runtime) {
    return (
      <div className="manager-pane">
        <div className="manager-empty">
          <Settings2 size={18} />
          <strong>Manager settings live in the desktop app.</strong>
          <span>The agent reads them from this Mac. The queue and activity still sync here.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="manager-pane">
      <div className="manager-status-grid">
        <div>
          <span className="faint">Model</span>
          <strong>{runtime.configured ? runtime.model : "Not configured"}</strong>
        </div>
        <div>
          <span className="faint">Runs</span>
          <strong>
            {runtime.loaded ? "Installed" : runtime.installed ? "Installed, not loaded" : "No LaunchAgent"}
          </strong>
        </div>
        <div>
          <span className="faint">Last run</span>
          <strong>
            {lastRun ? `${timeAgo(lastRun.startedAt)} · ${runState(lastRun)}` : "Never"}
          </strong>
        </div>
        <div>
          <span className="faint">Tokens today</span>
          <strong>
            {spentToday.toLocaleString()} / {form.dailyTokenBudget.toLocaleString()}
          </strong>
        </div>
      </div>

      <div className="manager-settings-row">
        <div>
          <span className="settings-label">Paused</span>
          <span className="faint manager-setting-hint">Stop every run, including mail.</span>
        </div>
        <Switch
          checked={form.paused}
          label="Pause the manager"
          onChange={(paused) => setForm({ ...form, paused })}
        />
      </div>
      <div className="manager-settings-row">
        <div>
          <span className="settings-label">Learning mode</span>
          <span className="faint manager-setting-hint">
            For the 21 days after its first run, apply reversible changes and let you review them
            instead of asking first.
          </span>
        </div>
        <Switch
          checked={form.learningMode}
          label="Learning mode"
          onChange={(learningMode) => setForm({ ...form, learningMode })}
        />
      </div>

      <div className="manager-grid-fields">
        <label className="manager-field">
          <span>Daily token budget</span>
          <input
            className="manager-input"
            type="number"
            min={1000}
            step={1000}
            value={form.dailyTokenBudget}
            onChange={(event) =>
              setForm({ ...form, dailyTokenBudget: Number(event.target.value) || 0 })
            }
          />
        </label>
        <label className="manager-field">
          <span>Question budget</span>
          <input
            className="manager-input"
            type="number"
            min={0}
            step={1000}
            value={form.askDailyBudget}
            onChange={(event) =>
              setForm({ ...form, askDailyBudget: Number(event.target.value) || 0 })
            }
          />
        </label>
        <label className="manager-field">
          <span>Writes per run</span>
          <input
            className="manager-input"
            type="number"
            min={1}
            max={50}
            value={form.maxWritesPerRun}
            onChange={(event) =>
              setForm({ ...form, maxWritesPerRun: Number(event.target.value) || 1 })
            }
          />
        </label>
        <label className="manager-field">
          <span>Quiet hours</span>
          <input
            className="manager-input"
            value={form.quietHours}
            placeholder="22:00-08:00"
            onChange={(event) => setForm({ ...form, quietHours: event.target.value })}
          />
        </label>
      </div>

      <label className="manager-field">
        <span>Watched Gmail labels</span>
        <input
          className="manager-input"
          value={form.watchLabels}
          placeholder="AI, Travel, Receipts"
          onChange={(event) => setForm({ ...form, watchLabels: event.target.value })}
        />
        <span className="faint manager-setting-hint">
          Only these folders are read. Everything else stays in the mailbox.
        </span>
      </label>
      <div className="manager-settings-row">
        <div>
          <span className="settings-label">Email</span>
          <span className="faint manager-setting-hint">
            Poll watched labels every half hour. Off until you add an app password.
          </span>
        </div>
        <Switch
          checked={form.emailEnabled}
          label="Email"
          onChange={(emailEnabled) => setForm({ ...form, emailEnabled })}
        />
      </div>

      <label className="manager-field">
        <span>Agent build path</span>
        <input
          className="manager-input"
          value={form.agentCliPath}
          placeholder="/Users/you/Documents/GitHub/ManageTime/tempo-agent/dist/cli.js"
          onChange={(event) => setForm({ ...form, agentCliPath: event.target.value })}
        />
        <span className="faint manager-setting-hint">
          Where Quick add and Ask find the built agent. Leave blank to discover it beside the
          repo; a packaged app should point at an absolute path.
        </span>
      </label>

      <div className="manager-actions">
        <button className="btn primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
          Save settings
        </button>
        <button className="btn" onClick={() => void runNow()}>
          <Play size={12} /> Run now
        </button>
      </div>
      {!runtime.loaded && (
        <div className="manager-note">
          The background agent is not loaded. From the repo, run{" "}
          <code>node tempo-agent/dist/cli.js install</code> once. Tempo will not install a
          LaunchAgent behind your back.
        </div>
      )}
      <div className="manager-paths faint">
        <div>Settings: {runtime.configPath}</div>
        <div>Secrets: {runtime.envPath}</div>
        <div>Agent: {runtime.cliPath ?? "not built"}</div>
      </div>
    </div>
  );
}

export function ManagerModal() {
  const tab = useUI((s) => s.managerTab);
  const setTab = useUI((s) => s.setManagerTab);
  const setOpen = useUI((s) => s.setManagerOpen);
  const proposals = useProposals();
  const preferences = usePreferences();
  const [runtime, setRuntime] = useState<ManagerRuntime | null>(null);
  const [loaded, setLoaded] = useState(false);

  const refreshRuntime = () => {
    void managerRuntime()
      .then((next) => setRuntime(next))
      .catch(() => setRuntime(null))
      .finally(() => setLoaded(true));
  };

  useEffect(() => {
    refreshRuntime();
    // The agent reads its folder from agent.json. The user already chose it in
    // Settings → Sync, so carry it over once instead of asking twice.
    void managerRuntime().then(async (next) => {
      if (!next || next.folder) return;
      const folder = await readSelectedSyncFolder().catch(() => null);
      if (!folder) return;
      await saveManagerSettings({ folder }).catch(() => undefined);
      refreshRuntime();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const pending = proposals.filter(isWaitingOnUser).length;
  const proposed = preferences.filter((preference) => preference.status === "proposed").length;
  const dayStart = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }, []);
  const filedToday = proposals.filter(
    (proposal) =>
      proposal.decidedAt != null &&
      proposal.decidedAt >= dayStart &&
      (proposal.status === "auto_applied" || proposal.status === "accepted"),
  ).length;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div className="modal manager-modal">
        <div className="modal-head">
          <span className="manager-mark">
            <Sparkles size={14} />
          </span>
          <span className="modal-title">Manager</span>
          <button
            type="button"
            className="manager-digest faint"
            title="Open the review queue"
            onClick={() => setTab("queue")}
          >
            {loaded && runtime && !runtime.configured
              ? "Dormant until a model is configured"
              : `Filed ${filedToday} today · ${pending} waiting for you`}
          </button>
          <div className="spacer" />
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close manager">
            <X size={15} />
          </button>
        </div>

        <div className="manager-tabs" role="tablist" aria-label="Manager">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              role="tab"
              aria-selected={tab === entry.id}
              className="manager-tab"
              data-active={tab === entry.id}
              onClick={() => setTab(entry.id)}
            >
              {entry.label}
              {entry.id === "queue" && pending > 0 && (
                <span className="manager-count">{pending}</span>
              )}
              {entry.id === "knowledge" && proposed > 0 && (
                <span className="manager-count">{proposed}</span>
              )}
            </button>
          ))}
        </div>

        <div className="manager-body">
          {tab === "queue" && <QueueTab runtime={runtime} refreshRuntime={refreshRuntime} />}
          {tab === "activity" && <ActivityTab />}
          {tab === "ask" && <AskTab runtime={runtime} />}
          {tab === "knowledge" && <KnowledgeTab />}
          {tab === "settings" && (
            <SettingsTab runtime={runtime} refreshRuntime={refreshRuntime} />
          )}
        </div>
      </div>
    </div>
  );
}
