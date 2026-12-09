import { describe, expect, it } from "vitest";
import type { ManagerCliResult } from "../desktop";
import { continueFromAnswer } from "./continue";

function continued(patch: Partial<ManagerCliResult> = {}): ManagerCliResult {
  return { status: "ok", proposals: [], ...patch };
}

describe("answer continuation", () => {
  it("sends the original request, the question and the answer into a new run", async () => {
    let sent = "";
    let folder = "";
    let excerpt = "";
    let answered = false;
    const outcome = await continueFromAnswer({
      question: "Which evenings work?",
      answer: "Tuesdays and Thursdays at 7",
      original: "schedule study time for my exams",
      folder: "/tmp/tempo",
      quickAdd: async (text, target, source, alreadyAnswered) => {
        sent = text;
        folder = target;
        excerpt = source;
        answered = alreadyAnswered;
        return continued({ summary: "Added two study blocks." });
      },
    });

    expect(sent).toContain("ORIGINAL REQUEST: schedule study time for my exams");
    expect(sent).toContain("QUESTION: Which evenings work?");
    expect(sent).toContain("ANSWER: Tuesdays and Thursdays at 7");
    expect(folder).toBe("/tmp/tempo");
    expect(excerpt).toBe("schedule study time for my exams");
    expect(answered).toBe(true);
    expect(outcome).toMatchObject({
      status: "continued",
      message: "Added two study blocks.",
      proposals: 0,
    });
  });

  it("reports a browser build instead of pretending the run happened", async () => {
    const outcome = await continueFromAnswer({
      question: "When?",
      answer: "Tomorrow",
      folder: null,
      quickAdd: async (_text, _folder, source, answered) => {
        expect(source).toBe("When?");
        expect(answered).toBe(true);
        return null;
      },
    });
    expect(outcome.status).toBe("needs-desktop");
  });

  it("keeps the manager's own message when no model is configured", async () => {
    const outcome = await continueFromAnswer({
      question: "When?",
      answer: "Tomorrow",
      folder: "/tmp",
      quickAdd: async () => ({ status: "not-configured", message: "Add a key first." }),
    });
    expect(outcome).toMatchObject({ status: "not-configured", message: "Add a key first." });
  });

  it("reports a paused run with its budget message", async () => {
    const outcome = await continueFromAnswer({
      question: "When?",
      answer: "Tomorrow",
      folder: "/tmp",
      quickAdd: async () =>
        continued({
          run: {
            status: "paused",
            error: "Today's token budget is spent. It resets tomorrow.",
            actions: 0,
            tokensIn: 0,
            tokensOut: 0,
          },
        }),
    });
    expect(outcome).toMatchObject({
      status: "paused",
      message: "Today's token budget is spent. It resets tomorrow.",
    });
  });

  it("counts new proposals when the run has no summary", async () => {
    const outcome = await continueFromAnswer({
      question: "When?",
      answer: "Tomorrow",
      folder: "/tmp",
      quickAdd: async () =>
        continued({
          proposals: [{ id: "p1", kind: "create_event", status: "pending", rationale: "r" }],
        }),
    });
    expect(outcome).toMatchObject({ status: "continued", proposals: 1 });
    expect(outcome.message).toContain("1 new proposal");
  });
});
