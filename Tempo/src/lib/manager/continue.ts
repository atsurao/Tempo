import { managerQuickAdd, type ManagerCliResult } from "../desktop";
import { buildAnswerMessage } from "./prompt";

/**
 * Answering a question is not the end of the request: a question ends the run,
 * so the answer has to start the next one. This turns a card's answer into that
 * run and returns one outcome the card can show, instead of leaving the UI to
 * re-derive it from the CLI's result.
 */

export type ContinuationStatus =
  | "continued"
  | "needs-desktop"
  | "not-configured"
  | "paused";

export interface ContinuationOptions {
  question: string;
  answer: string;
  /** The line the person originally typed, when the run recorded one. */
  original?: string | null;
  folder?: string | null;
  /** Injected by tests; the packaged app uses the Tauri command. */
  quickAdd?: (
    text: string,
    folder: string,
    excerpt: string,
    answered: boolean,
  ) => Promise<ManagerCliResult | null>;
}

export interface ContinuationResult {
  status: ContinuationStatus;
  /** What the card should tell the person. */
  message: string;
  /** Proposals the follow-up run recorded, when it ran. */
  proposals: number;
}

export async function continueFromAnswer(
  options: ContinuationOptions,
): Promise<ContinuationResult> {
  const quickAdd = options.quickAdd ?? managerQuickAdd;
  const excerpt = options.original?.trim() || options.question;
  const result = await quickAdd(
    buildAnswerMessage({
      question: options.question,
      answer: options.answer,
      original: options.original,
    }),
    options.folder ?? "",
    excerpt,
    true,
  );

  if (!result) {
    return {
      status: "needs-desktop",
      message: "Continuing the manager needs the desktop app.",
      proposals: 0,
    };
  }
  if (result.status === "not-configured") {
    return {
      status: "not-configured",
      message: result.message ?? "Add a model key in Manager → Settings, then answer again.",
      proposals: 0,
    };
  }
  if (result.run?.status === "paused") {
    return {
      status: "paused",
      message: result.run.error ?? "The manager is paused. Turn it back on and answer again.",
      proposals: 0,
    };
  }

  const proposals = result.proposals?.length ?? 0;
  return {
    status: "continued",
    message:
      result.summary ||
      (proposals > 0
        ? `Answered; ${proposals} new proposal${proposals === 1 ? "" : "s"} arrived.`
        : "Answered. Nothing else needed changing."),
    proposals,
  };
}
