import type { Item } from "../../Tempo/src/types";
import { ManagerError } from "../../Tempo/src/lib/manager/errors";
import { runToolLoop } from "../../Tempo/src/lib/manager/loop";
import type { ModelClient } from "../../Tempo/src/lib/manager/model";
import { buildAskMessage, buildRunMessage, buildSystemPrompt } from "../../Tempo/src/lib/manager/prompt";
import { createTools } from "../../Tempo/src/lib/manager/tools";
import type {
  Proposal,
  RunLog,
  RunTrigger,
  SourceKind,
} from "../../Tempo/src/lib/manager/types";
import type { SyncReplica } from "../../Tempo/src/lib/sync/replica";
import type { AgentConfig } from "./config";
import { isPaused, localDay } from "./config";
import { ManagerStore } from "./store";
import { learningModeActive, type AgentState } from "./runtime";
import { createWriter } from "./write";

/**
 * One manager run: read the journal, give the model a snapshot, let it call
 * tools, and record every write as a proposal before it lands. The policy, not
 * the prompt, decides what may apply itself.
 */

export interface RunDeps {
  config: AgentConfig;
  replica: SyncReplica;
  state: AgentState | null;
  client: ModelClient;
  now?: number;
}

export interface RunOutcome {
  run: RunLog;
  proposals: Proposal[];
  summary: string;
  tokensIn: number;
  tokensOut: number;
  citations: string[];
}

export interface RunOptions {
  trigger: RunTrigger;
  sourceKind?: SourceKind;
  goal?: string;
  readOnly?: boolean;
  maxWrites?: number;
  budgetKey?: "usage" | "askUsage";
  /** The line the person typed, shown on the review card. */
  sourceExcerpt?: string;
  /** False once the person has answered one clarification for this request. */
  allowQuestions?: boolean;
  /** Retry once when the run ends without recording anything. */
  nudgeOnEmpty?: boolean;
}

function usageOf(
  state: AgentState | null,
  key: "usage" | "askUsage",
  day: string,
): number {
  const usage = state?.[key];
  return usage && usage.day === day ? usage.tokens : 0;
}

function addUsage(
  state: AgentState | null,
  key: "usage" | "askUsage",
  day: string,
  tokens: number,
): void {
  if (!state) return;
  const current = state[key];
  state[key] =
    current && current.day === day
      ? { day, tokens: current.tokens + tokens }
      : { day, tokens };
}

function defaultGoal(trigger: RunTrigger, now: number): string {
  const date = new Date(now).toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
  if (trigger === "morning") {
    return `Look at the next three days for ${date}. Do not add anything for this instruction itself; it is not a calendar item. Add only what the week plainly needs from this snapshot, complete nothing that is not already done, and fill a missing time with the best free slot instead of asking. Ask once only if no sensible option exists.`;
  }
  if (trigger === "evening") {
    return `Check that tomorrow is realistic for ${date}. Do not add anything for this instruction itself; it is not a calendar item. Fix an obvious clash or an unscheduled task, complete nothing that is not already done, and fill a missing time with the best free slot rather than a question. Ask once only if no sensible option exists.`;
  }
  return `Keep the next seven days current for ${date}. Add only clear, explicit work, resolve an obvious clash, and pick the best time from the snapshot rather than asking. Ask once only if a guess would move something the user made.`;
}

export async function performRun(deps: RunDeps, options: RunOptions): Promise<RunOutcome> {
  const now = deps.now ?? Date.now();
  const day = localDay(now);
  const store = new ManagerStore(deps.replica, () => now);
  const budgetKey = options.budgetKey ?? "usage";
  const budget =
    budgetKey === "askUsage" ? deps.config.askDailyBudget : deps.config.dailyTokenBudget;

  const pausedRun = async (error: string): Promise<RunOutcome> => {
    const run = store.startRun(options.trigger, deps.client.model);
    const finished = store.finishRun(run.id, { status: "paused", error });
    // A paused run is still part of the audit trail; flush it so the app sees it.
    await deps.replica.flush();
    return { run: finished, proposals: [], summary: "", tokensIn: 0, tokensOut: 0, citations: [] };
  };

  if (deps.config.paused) {
    return pausedRun("The manager is paused. Turn it back on in Manager settings.");
  }
  if (usageOf(deps.state, budgetKey, day) >= budget) {
    return pausedRun(
      budgetKey === "askUsage"
        ? "Today's question budget is spent. It resets tomorrow."
        : "Today's token budget is spent. It resets tomorrow.",
    );
  }

  const run = store.startRun(options.trigger, deps.client.model);
  await deps.replica.flush();

  // Usage arrives one completion at a time. Keep the latest totals so a run
  // that fails partway still reports what the provider actually charged.
  let tokensIn = 0;
  let tokensOut = 0;
  let usageReported = false;
  let usageCharged = false;

  const proposals: Proposal[] = [];
  const seen = new Set<string>();
  const readOnly = options.readOnly ?? false;
  // The snapshot the model reasons about. A row that changes before dispatch
  // is dropped, never overwritten with the stale plan.
  const baseline = new Map(store.items().map((item) => [item.id, item.updatedAt]));
  const items = () => Promise.resolve(store.items());
  const learningMode = learningModeActive(deps.config.learningMode, deps.state, now);

  const dispatch = createWriter({
    config: deps.config,
    store,
    now,
    sourceKind: options.sourceKind ?? "manual",
    readOnly,
    seen,
    proposals,
    baseline,
    sourceExcerpt: options.sourceExcerpt,
    paused: () => isPaused(deps.config),
    learningMode,
    runTrigger: options.trigger,
  });

  try {
    const tools = createTools({ items, readOnly, now: () => now });
    const allowQuestions = options.allowQuestions !== false;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const system = buildSystemPrompt({
      now,
      preferences: store.preferences(),
      timezone,
      allowQuestions,
    });
    const goal = buildRunMessage({
      goal: options.goal ?? defaultGoal(options.trigger, now),
      items: store.items(),
      now,
      timezone,
    });

    const result = await runToolLoop({
      client: deps.client,
      tools,
      system,
      goal,
      dispatch,
      allowQuestions,
      nudgeOnEmpty: options.nudgeOnEmpty,
      maxWrites: options.maxWrites ?? deps.config.maxWritesPerRun,
      onUsage: (usage) => {
        tokensIn = usage.tokensIn;
        tokensOut = usage.tokensOut;
        usageReported = usage.usageReported;
      },
    });
    tokensIn = result.tokensIn;
    tokensOut = result.tokensOut;
    usageReported = result.usageReported;

    addUsage(deps.state, budgetKey, day, result.tokensIn + result.tokensOut);
    usageCharged = true;
    const finished = store.finishRun(run.id, {
      status: result.paused ? "paused" : result.status === "capped" ? "capped" : "ok",
      actions: result.writes,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      usageReported,
      error: null,
    });
    await deps.replica.flush();
    return {
      run: finished,
      proposals,
      summary: result.summary,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      citations: result.citations,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!usageCharged) addUsage(deps.state, budgetKey, day, tokensIn + tokensOut);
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

export async function performQuickAdd(
  deps: RunDeps,
  text: string,
  /** The person's own line, when the text is an internal continuation goal. */
  excerpt?: string | null,
  /** True when the person already answered one question for this request. */
  answered = false,
): Promise<RunOutcome> {
  const goal = [
    "The user typed this into Tempo's quick add. Turn it into the right item or items.",
    `TEXT: ${text}`,
    "If it is a time commitment (schedule, book, block, meet, class, study, appointment, lunch), create an event and give it a default slot.",
    "If it is a piece of work to get done (finish, submit, review, buy, write, send, fix), call createTask and leave dueAt off unless a deadline is stated.",
    "Record every item and every time the text names, once each; never add an alternate time or a second version of one item.",
    "If a date or time is vague, choose the best slot from the snapshot, findFreeSlots and the user's patterns; do not ask unless even a reasonable guess is impossible.",
  ].join("\n");
  return performRun(deps, {
    trigger: "on_demand",
    sourceKind: "quick_add",
    goal,
    maxWrites: 5,
    sourceExcerpt: excerpt?.trim() || text,
    allowQuestions: !answered,
    nudgeOnEmpty: true,
  });
}

export interface AskOutcome {
  run: RunLog;
  answer: string;
  citations: Item[];
  tokensIn: number;
  tokensOut: number;
}

export async function performAsk(
  deps: RunDeps,
  question: string,
): Promise<AskOutcome> {
  const now = deps.now ?? Date.now();
  const day = localDay(now);
  const store = new ManagerStore(deps.replica, () => now);

  const paused = async (error: string): Promise<AskOutcome> => {
    const run = store.startRun("on_demand", deps.client.model);
    const finished = store.finishRun(run.id, { status: "paused", error });
    await deps.replica.flush();
    return { run: finished, answer: error, citations: [], tokensIn: 0, tokensOut: 0 };
  };

  if (deps.config.paused) return paused("The manager is paused.");
  if (usageOf(deps.state, "askUsage", day) >= deps.config.askDailyBudget) {
    return paused("Today's question budget is spent. It resets tomorrow.");
  }

  const run = store.startRun("on_demand", deps.client.model);
  await deps.replica.flush();

  let tokensIn = 0;
  let tokensOut = 0;
  let usageReported = false;
  let usageCharged = false;

  try {
    const tools = createTools({
      items: async () => store.items(),
      readOnly: true,
      now: () => now,
    });
    const system = [
      buildSystemPrompt({
        now,
        preferences: store.preferences(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      "",
      "This is an Ask run. It has no write tools. Answer from the snapshot only, in at most four short lines, and cite the items you used through finish(itemIds).",
    ].join("\n");

    const result = await runToolLoop({
      client: deps.client,
      tools,
      system,
      goal: buildAskMessage(
        question,
        store.items(),
        now,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ),
      dispatch: async () => {
        throw new ManagerError("An Ask run cannot write.");
      },
      maxWrites: 0,
      onUsage: (usage) => {
        tokensIn = usage.tokensIn;
        tokensOut = usage.tokensOut;
        usageReported = usage.usageReported;
      },
    });
    tokensIn = result.tokensIn;
    tokensOut = result.tokensOut;
    usageReported = result.usageReported;

    addUsage(deps.state, "askUsage", day, result.tokensIn + result.tokensOut);
    usageCharged = true;
    const finished = store.finishRun(run.id, {
      status: result.status === "capped" ? "capped" : "ok",
      actions: 0,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      usageReported,
    });
    await deps.replica.flush();

    const byId = new Map(store.items().map((item) => [item.id, item]));
    const citations = result.citations
      .map((id) => byId.get(id))
      .filter((item): item is Item => Boolean(item));
    return {
      run: finished,
      answer: result.summary,
      citations,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!usageCharged) addUsage(deps.state, "askUsage", day, tokensIn + tokensOut);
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

/**
 * Which scheduled job this invocation is. launchd wakes us every half hour for
 * mail; the first run after 05:00 is the morning sweep, the first after 17:00
 * the evening one, and everything else is a mail poll.
 */
export function scheduledTrigger(
  now: number,
  lastTriggers: Record<string, string> | undefined,
): RunTrigger {
  const day = localDay(now);
  const hour = new Date(now).getHours();
  const key = (trigger: RunTrigger) => `${day}:${trigger}`;
  if (hour >= 5 && hour < 12 && !lastTriggers?.[key("morning")]) return "morning";
  if (hour >= 17 && hour < 23 && !lastTriggers?.[key("evening")]) return "evening";
  return "mail_poll";
}

export function markTrigger(
  state: AgentState | null,
  trigger: RunTrigger,
  now: number,
): void {
  if (!state) return;
  state.lastTriggers = { ...(state.lastTriggers ?? {}), [`${localDay(now)}:${trigger}`]: "1" };
}
