import { isGenerationFailure, ManagerError } from "./errors";
import type { ChatMessage, ModelClient, ModelReply, ModelToolCall } from "./model";
import type { ProposedAction } from "./tools";
import { TOOL_DEFINITIONS, isProposedAction, type ManagerTools } from "./tools";
import { toolSpecs, validateToolArgs } from "./validate";

/**
 * The tool-calling loop, with no model vendor and no store inside it.
 *
 * The client, the tools and the dispatcher are all injected, so a scripted
 * client can exercise every branch without a network, and the same loop runs
 * inside the headless agent.
 */

export interface DispatchResult {
  /** What the model is told happened, e.g. "Recorded p_1; it will ask first." */
  message: string;
  applied: boolean;
  proposalId?: string;
  /** False when a duplicate or stale write was skipped and nothing was recorded. */
  recorded?: boolean;
  /** True when the manager was paused during the run and the write was refused. */
  paused?: boolean;
}

export interface LoopOptions {
  client: ModelClient;
  tools: ManagerTools;
  system: string;
  goal: string;
  dispatch: (action: ProposedAction) => Promise<DispatchResult>;
  maxSteps?: number;
  maxWrites?: number;
  maxToolErrors?: number;
  /** False once the person has answered one clarification for this request. */
  allowQuestions?: boolean;
  /** Retry once when a write-capable run ends without recording anything. */
  nudgeOnEmpty?: boolean;
  /** Called after every completion with the running totals. */
  onUsage?: (usage: {
    tokensIn: number;
    tokensOut: number;
    usageReported: boolean;
  }) => void;
}

export type LoopStatus = "ok" | "capped";

export interface LoopResult {
  summary: string;
  citations: string[];
  writes: number;
  tokensIn: number;
  tokensOut: number;
  /** False when any completion in the run omitted its usage block. */
  usageReported: boolean;
  status: LoopStatus;
  steps: number;
  /** True when a write was refused because the manager was paused mid-run. */
  paused?: boolean;
}

const DEFAULT_MAX_STEPS = 12;
const DEFAULT_MAX_WRITES = 10;
const DEFAULT_MAX_TOOL_ERRORS = 3;

function toolMessage(call: ModelToolCall, content: string): ChatMessage {
  return { role: "tool", tool_call_id: call.id, name: call.name, content };
}

function recordedSummary(count: number): string {
  return `Recorded ${count} ${count === 1 ? "proposal" : "proposals"}.`;
}

function decodeFinishSummary(text: string): {
  summary: string;
  itemIds: string[];
  question?: string;
  options?: string[];
} {
  let summary = text.trim();
  let itemIds: unknown[] = [];
  let question: string | undefined;
  let options: string[] | undefined;
  // gpt-oss sometimes returns the whole finish object as text, either as the
  // finish argument or as the closing message, and sometimes puts a question
  // there instead of calling askUser. The card should show a sentence, not
  // `{"itemIds":…}`.
  if (summary.startsWith("{")) {
    try {
      const parsed = JSON.parse(summary) as Record<string, unknown>;
      if (typeof parsed.summary === "string") summary = parsed.summary.trim();
      if (Array.isArray(parsed.itemIds)) itemIds = parsed.itemIds;
      if (typeof parsed.question === "string" && parsed.question.trim()) {
        question = parsed.question.trim();
        if (Array.isArray(parsed.options)) {
          options = parsed.options.filter(
            (option): option is string => typeof option === "string",
          );
        }
        if (typeof parsed.summary !== "string") summary = question;
      }
    } catch {
      // Keep the model's text when it is not valid JSON.
    }
  }
  return {
    summary,
    itemIds: itemIds.filter((id): id is string => typeof id === "string").slice(0, 20),
    question,
    options,
  };
}

function finishResult(args: Record<string, unknown>): {
  summary: string;
  itemIds: string[];
  question?: string;
  options?: string[];
} {
  const decoded = decodeFinishSummary(String(args.summary ?? ""));
  const provided = Array.isArray(args.itemIds) ? args.itemIds : [];
  const itemIds = provided.length > 0 ? provided : decoded.itemIds;
  return {
    ...decoded,
    itemIds: itemIds.filter((id): id is string => typeof id === "string").slice(0, 20),
  };
}

function echoCall(call: ModelToolCall) {
  return {
    id: call.id,
    type: "function" as const,
    function: { name: call.name, arguments: call.raw },
  };
}

export async function runToolLoop(options: LoopOptions): Promise<LoopResult> {
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const maxWrites = options.maxWrites ?? DEFAULT_MAX_WRITES;
  const maxToolErrors = options.maxToolErrors ?? DEFAULT_MAX_TOOL_ERRORS;
  const askAllowed = options.allowQuestions !== false;
  // Hide askUser once the request has had its one clarification. A model that
  // still names it is told why instead of being able to queue a second card.
  const availableNames = options.tools
    .names()
    .filter((name) => askAllowed || name !== "askUser");

  const messages: ChatMessage[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.goal },
  ];

  let tokensIn = 0;
  let tokensOut = 0;
  let usageReported = true;
  let writes = 0;
  let toolErrors = 0;
  let summary = "";
  let citations: string[] = [];
  let finished = false;
  let capped = false;
  let paused = false;
  let steps = 0;
  let nudged = false;
  let generationRetried = false;
  let skipped = 0;

  const askFromClosing = async (question: string, presets?: string[]): Promise<boolean> => {
    try {
      const action = await options.tools.call("askUser", {
        question,
        options: presets ?? [],
        rationale: "The request needs one answer before Tempo can continue.",
      });
      if (!isProposedAction(action)) return false;
      const dispatched = await options.dispatch(action);
      if (dispatched.recorded !== false) writes += 1;
      summary = "Asked a question. Answer it in the Manager queue to continue.";
      finished = true;
      return true;
    } catch {
      return false;
    }
  };

  while (steps < maxSteps && !finished && !capped) {
    steps += 1;
    let reply: ModelReply;
    try {
      reply = await options.client.complete(
        messages,
        toolSpecs(TOOL_DEFINITIONS, availableNames),
      );
    } catch (error) {
      // A rejected generation is often a one-off bad tool call. Before any
      // action is recorded, one retry is cheaper than making the person retype
      // the request; after a write, close with what was recorded instead.
      if (isGenerationFailure(error) && writes === 0 && !generationRetried && steps < maxSteps) {
        generationRetried = true;
        messages.push({
          role: "user",
          content:
            "The last tool call was rejected before it reached Tempo. Retry with one valid tool call and plain JSON arguments.",
        });
        continue;
      }
      // Groq parses the model's own tool calls and rejects a response it cannot
      // read (output_parse_failed or tool_use_failed) before Tempo sees it. If
      // this run already recorded proposals, losing them and the whole run over
      // a missing closing line is worse than closing with what was recorded.
      if (writes > 0 && isGenerationFailure(error)) {
        summary = `Recorded ${writes} ${writes === 1 ? "proposal" : "proposals"}; the provider stopped the model before it could finish.`;
        finished = true;
        break;
      }
      throw error;
    }
    tokensIn += reply.tokensIn;
    tokensOut += reply.tokensOut;
    usageReported = usageReported && reply.usageReported !== false;
    options.onUsage?.({ tokensIn, tokensOut, usageReported });

    messages.push({
      role: "assistant",
      content: reply.content || null,
      tool_calls: reply.toolCalls.map(echoCall),
    });

    if (reply.toolCalls.length === 0) {
      const decoded = decodeFinishSummary(reply.content);
      if (
        decoded.question &&
        askAllowed &&
        (await askFromClosing(decoded.question, decoded.options))
      ) {
        break;
      }
      if (decoded.question && !askAllowed && writes > 0) {
        summary = recordedSummary(writes);
        finished = true;
        break;
      }
      if (options.nudgeOnEmpty && writes === 0 && !nudged && steps < maxSteps) {
        // A clear request that ends with "Nothing to do" is a dead end the
        // person cannot act on. Give the model one more turn with a direct
        // instruction before accepting that answer.
        nudged = true;
        messages.push({
          role: "user",
          content: askAllowed
            ? 'No action was recorded. Do not answer with "Nothing to do": record the best action now using the calendar\'s defaults, or ask your one question.'
            : 'No action was recorded. Do not answer with "Nothing to do": record the best action now using the calendar\'s defaults; do not ask.',
        });
        continue;
      }
      const closing = decoded.summary;
      if (decoded.itemIds.length > 0) citations = decoded.itemIds;
      // A run that already recorded something must say so. Models sometimes
      // answer "Nothing to do" right after creating a proposal; that toast
      // would contradict the cards waiting in the queue.
      summary =
        writes > 0 &&
        (!closing || /^(nothing( else)? to do|no action (needed|taken)|nothing else needed)[.!]?$/i.test(closing))
          ? `Recorded ${writes} ${writes === 1 ? "proposal" : "proposals"}.`
          : closing || "Nothing to do.";
      finished = true;
      break;
    }

    let asked = false;

    for (const call of reply.toolCalls) {
      if (call.parseError) {
        toolErrors += 1;
        messages.push(toolMessage(call, `Rejected: ${call.parseError}`));
        continue;
      }
      if (call.name === "askUser" && !askAllowed) {
        // A policy refusal is not an unusable call: counting it could abort a
        // run whose model is merely slow to take the hint. Tell it and move on.
        messages.push(
          toolMessage(
            call,
            "Rejected: this request has already been clarified once. Choose the best option from the snapshot, record it, and say what you assumed.",
          ),
        );
        continue;
      }
      if (!availableNames.includes(call.name as never)) {
        toolErrors += 1;
        messages.push(
          toolMessage(call, `Rejected: there is no tool called "${call.name}". Available: ${availableNames.join(", ")}.`),
        );
        continue;
      }

      let args: Record<string, unknown>;
      try {
        args = validateToolArgs(call.name, call.arguments);
      } catch (error) {
        toolErrors += 1;
        messages.push(toolMessage(call, `Rejected: ${(error as Error).message}`));
        continue;
      }

      if (call.name === "askUser" && asked) {
        messages.push(
          toolMessage(
            call,
            "Rejected: this run already asked its one question. Continue with the best option from the snapshot.",
          ),
        );
        continue;
      }

      if (call.name === "finish") {
        if (options.nudgeOnEmpty && writes === 0 && !nudged && steps < maxSteps) {
          nudged = true;
          messages.push(
            toolMessage(
              call,
              JSON.stringify({
                ok: false,
                message: askAllowed
                  ? "Nothing was recorded. Record the best action now using the calendar's defaults, or ask your one question; do not finish with nothing."
                  : "Nothing was recorded. Record the best action now using the calendar's defaults; do not ask and do not finish with nothing.",
              }),
            ),
          );
          continue;
        }
        const finishedResult = finishResult(args);
        if (
          finishedResult.question &&
          askAllowed &&
          (await askFromClosing(finishedResult.question, finishedResult.options))
        ) {
          messages.push(toolMessage(call, JSON.stringify({ ok: true })));
          break;
        }
        summary =
          finishedResult.question && !askAllowed && writes > 0
            ? recordedSummary(writes)
            : finishedResult.summary;
        citations = finishedResult.itemIds;
        finished = true;
        messages.push(toolMessage(call, JSON.stringify({ ok: true })));
        break;
      }

      let result: unknown;
      try {
        result = await options.tools.call(call.name, args);
      } catch (error) {
        toolErrors += 1;
        messages.push(toolMessage(call, `Rejected: ${(error as Error).message}`));
        continue;
      }

      if (isProposedAction(result)) {
        if (writes >= maxWrites) {
          capped = true;
          messages.push(
            toolMessage(call, `Refused: this run has reached its ${maxWrites}-write cap.`),
          );
          break;
        }
        const dispatched = await options.dispatch(result);
        if (dispatched.paused) {
          paused = true;
          summary = dispatched.message;
          finished = true;
          break;
        }
        // A queued proposal counts; a skipped duplicate or a stale write does
        // not, so the run's action count matches the cards it produced.
        if (dispatched.recorded === false) {
          skipped += 1;
        } else {
          skipped = 0;
          writes += 1;
        }
        if (result.kind === "question") asked = true;
        messages.push(
          toolMessage(
            call,
            JSON.stringify({
              ok: dispatched.recorded !== false,
              proposalId: dispatched.proposalId ?? null,
              applied: dispatched.applied,
              message: dispatched.message,
            }),
          ),
        );
        if (skipped >= 3 && writes > 0) {
          // The model is repeating a skipped proposal instead of finishing.
          // Keep what it recorded and stop paying for more attempts.
          summary = recordedSummary(writes);
          finished = true;
          break;
        }
      } else {
        messages.push(toolMessage(call, JSON.stringify(result)));
      }
    }

    if (!finished && asked) {
      // Nothing can happen until the person answers, and asking the provider
      // for a closing line after a tool turn is exactly where gpt-oss on Groq
      // gets rejected. The answer starts a new run instead.
      summary = "Asked a question. Answer it in the Manager queue to continue.";
      finished = true;
      break;
    }

    if (toolErrors >= maxToolErrors) {
      throw new ManagerError(
        `The model made ${toolErrors} unusable tool calls; this run was stopped before it could do more.`,
      );
    }
  }

  if (!finished && !capped) capped = true;
  return {
    summary:
      summary ||
      (capped
        ? writes > 0
          ? `${recordedSummary(writes)} The run reached its step limit.`
          : "Stopped at the run limit."
        : "Done."),
    citations,
    writes,
    tokensIn,
    tokensOut,
    usageReported,
    status: capped ? "capped" : "ok",
    steps,
    paused,
  };
}
