import { describe, expect, it } from "vitest";
import { planProposalWrite } from "./apply";
import { ManagerPlanError, ModelError } from "./errors";
import { preferenceCandidates, newPreferenceRows } from "./learn";
import { runToolLoop } from "./loop";
import { OpenAICompatibleClient, parseCompletion, type ModelClient, type ModelReply } from "./model";
import {
  buildAnswerMessage,
  buildRunMessage,
  buildSnapshot,
  buildSystemPrompt,
} from "./prompt";
import { createTools, type ProposedAction } from "./tools";
import { TOOL_SCHEMAS, validateToolArgs } from "./validate";
import type { Preference, Proposal } from "./types";
import type { Item } from "../../types";

const NOW = new Date(2027, 2, 3, 9, 0, 0, 0).getTime();
const HOUR = 3_600_000;

function item(patch: Partial<Item> = {}): Item {
  return {
    id: "i1",
    type: "task",
    title: "Read",
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

function proposal(patch: Partial<Proposal> = {}): Proposal {
  return {
    id: "p1",
    kind: "create_event",
    actionClass: "create_event_manual",
    payload: { title: "Flight", start: NOW, end: NOW + HOUR },
    applied: null,
    rationale: "r",
    confidence: 1,
    sourceKind: "manual",
    sourceRef: null,
    status: "pending",
    undoPayload: null,
    createdAt: NOW,
    decidedAt: null,
    ...patch,
  };
}

function reply(patch: Partial<ModelReply> = {}): ModelReply {
  return { content: "", toolCalls: [], tokensIn: 10, tokensOut: 5, finishReason: "stop", ...patch };
}

const WRITE_TOOL_NAMES = new Set([
  "createEvent",
  "createTask",
  "updateItem",
  "completeTask",
  "askUser",
  "addPreference",
]);

function toolCall(name: string, args: Record<string, unknown>, id = "c1") {
  const withRationale =
    WRITE_TOOL_NAMES.has(name) && !("rationale" in args)
      ? { ...args, rationale: "Test rationale." }
      : args;
  return {
    id,
    name,
    arguments: withRationale,
    raw: JSON.stringify(withRationale),
    parseError: null,
  };
}

function scripted(replies: ModelReply[]): ModelClient {
  let index = 0;
  return {
    model: "test-model",
    async complete() {
      const next = replies[index] ?? reply({ content: "done" });
      index += 1;
      return next;
    },
  };
}

const tools = (readOnly = false) =>
  createTools({ items: async () => [item()], readOnly, now: () => NOW });

describe("apply planner", () => {
  it("plans a creation without touching a database", () => {
    const plan = planProposalWrite(proposal(), proposal().payload, {
      existing: null,
      now: NOW,
      newId: () => "i_new",
    });
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0].table).toBe("items");
    expect(plan.rows[0].row).toMatchObject({ id: "i_new", type: "event", title: "Flight" });
    expect(plan.undoPayload.created).toEqual(["i_new"]);
  });

  it("keeps the complete prior row for an edit", () => {
    const existing = item({ title: "Before" });
    const plan = planProposalWrite(
      proposal({ kind: "update_item", payload: { targetId: "i1", title: "After" } }),
      { targetId: "i1", title: "After" },
      { existing, now: NOW },
    );
    expect(plan.rows[0].row).toMatchObject({ title: "After" });
    expect(plan.undoPayload.previous[0].title).toBe("Before");
  });

  it("keeps an event's span when only one endpoint moves", () => {
    const existing = item({
      type: "event",
      start: NOW,
      end: NOW + HOUR,
    });
    const later = planProposalWrite(
      proposal({ kind: "update_item", payload: { targetId: "i1", start: NOW + 2 * HOUR } }),
      { targetId: "i1", start: NOW + 2 * HOUR },
      { existing, now: NOW },
    );
    expect(later.rows[0].row).toMatchObject({ start: NOW + 2 * HOUR, end: NOW + 3 * HOUR });

    const allDay = item({
      type: "event",
      allDay: true,
      start: NOW,
      end: NOW + 24 * HOUR,
    });
    const nextDay = planProposalWrite(
      proposal({ kind: "update_item", payload: { targetId: "i1", start: NOW + 24 * HOUR } }),
      { targetId: "i1", start: NOW + 24 * HOUR },
      { existing: allDay, now: NOW },
    );
    expect(nextDay.rows[0].row).toMatchObject({ start: NOW + 24 * HOUR, end: NOW + 48 * HOUR });
  });

  it("rejects a span that would end before it starts", () => {
    const existing = item({ type: "event", start: NOW, end: NOW + HOUR });
    expect(() =>
      planProposalWrite(
        proposal({ kind: "update_item", payload: { targetId: "i1", start: NOW + HOUR } }),
        { targetId: "i1", start: NOW + HOUR, end: NOW },
        { existing, now: NOW },
      ),
    ).toThrow(ManagerPlanError);
  });

  it("refuses a missing target or a mailbox change", () => {
    expect(() =>
      planProposalWrite(proposal({ kind: "complete_task" }), { targetId: "gone" }, { existing: null, now: NOW }),
    ).toThrow(ManagerPlanError);
    expect(() =>
      planProposalWrite(proposal({ kind: "label_email" }), { messageId: "m1" }, { existing: null, now: NOW }),
    ).toThrow(/email path/);
  });

  it("turns a standing preference into a preference row with an undo", () => {
    const plan = planProposalWrite(
      proposal({ kind: "add_preference" }),
      { statement: "keep events to 30 minutes" },
      { existing: null, now: NOW, newId: () => "pref_1" },
    );
    expect(plan.rows[0]).toMatchObject({
      table: "preferences",
      row: { id: "pref_1", statement: "keep events to 30 minutes", status: "active" },
    });
    expect(plan.undoPayload.preferences).toEqual(["pref_1"]);
  });
});

describe("tool validation", () => {
  it("rejects bad arguments before a tool runs", () => {
    expect(() => validateToolArgs("createEvent", { title: "x", start: 2, end: 1 })).toThrow(/after/);
    expect(() => validateToolArgs("getItems", { from: "today", to: 1 })).toThrow(/number/);
    expect(() => validateToolArgs("completeTask", {})).toThrow(/targetId/);
    expect(() => validateToolArgs("askUser", { question: "?", options: [1] })).toThrow(/strings/);
    expect(() => validateToolArgs("nope", {})).toThrow(/no tool/);
  });

  it("trims unknown keys so they cannot ride through", () => {
    expect(
      validateToolArgs("completeTask", {
        targetId: "i1",
        rationale: "The task is finished.",
        surprise: true,
      }),
    ).toEqual({ targetId: "i1", rationale: "The task is finished." });
  });

  it("accepts null for an omitted askUser options list", () => {
    expect(
      validateToolArgs("askUser", {
        question: "When?",
        rationale: "The request has no usable time.",
        options: null,
      }),
    ).toEqual({
      question: "When?",
      rationale: "The request has no usable time.",
      options: [],
    });
  });

  it("accepts null for every optional tool argument", () => {
    expect(
      validateToolArgs("findFreeSlots", { from: NOW, to: NOW + HOUR, durationMin: null }),
    ).toEqual({ from: NOW, to: NOW + HOUR });
    expect(
      validateToolArgs("finish", { summary: "ok", itemIds: null }),
    ).toEqual({ summary: "ok" });
    expect(
      validateToolArgs("createEvent", {
        title: "Flight",
        rationale: "The confirmation names this flight.",
        start: NOW,
        end: NOW + HOUR,
        allDay: null,
        location: null,
        recurrence: null,
      }),
    ).toEqual({
      title: "Flight",
      rationale: "The confirmation names this flight.",
      start: NOW,
      end: NOW + HOUR,
    });
    expect(
      validateToolArgs("addPreference", {
        statement: "Keep it short",
        rationale: "Three edits kept the same duration.",
        domain: null,
      }),
    ).toEqual({
      statement: "Keep it short",
      rationale: "Three edits kept the same duration.",
    });
    expect(
      validateToolArgs("askUser", {
        question: "When?",
        rationale: "The request names no usable day.",
        options: [null, "Tomorrow"],
      }),
    ).toEqual({
      question: "When?",
      rationale: "The request names no usable day.",
      options: ["Tomorrow"],
    });
    expect(validateToolArgs("finish", { summary: "ok", itemIds: [null, "i1"] })).toEqual({
      summary: "ok",
      itemIds: ["i1"],
    });
    expect(() =>
      validateToolArgs("createEvent", {
        title: "Flight",
        start: NOW,
        end: NOW + HOUR,
        recurrence: { rrule: null },
      }),
    ).toThrow(/rrule/);
  });

  it("accepts a task with no date and rejects a non-numeric due date", () => {
    expect(
      validateToolArgs("createTask", {
        title: "Finish the report",
        rationale: "The request calls it a piece of work.",
        dueAt: null,
      }),
    ).toEqual({
      title: "Finish the report",
      rationale: "The request calls it a piece of work.",
    });
    expect(() => validateToolArgs("createTask", { title: "" })).toThrow(/title/);
    expect(() =>
      validateToolArgs("createTask", {
        title: "x",
        rationale: "The request names a deadline.",
        dueAt: "tomorrow",
      }),
    ).toThrow(/dueAt/);
  });

  it("requires a rationale on every write", () => {
    expect(() => validateToolArgs("createTask", { title: "Finish" })).toThrow(/rationale/);
    expect(() =>
      validateToolArgs("createEvent", { title: "Flight", start: NOW, end: NOW + HOUR }),
    ).toThrow(/rationale/);
  });

  it("normalizes a one-sentence rationale for the activity log", () => {
    expect(
      validateToolArgs("createEvent", {
        title: "Flight",
        start: NOW,
        end: NOW + HOUR,
        rationale: "  The confirmation names this flight.\n",
      }),
    ).toMatchObject({ rationale: "The confirmation names this flight." });
    expect(() =>
      validateToolArgs("createTask", { title: "Finish", rationale: "   " }),
    ).toThrow(/rationale/);
    const long = validateToolArgs("createTask", {
      title: "Finish",
      rationale: "x".repeat(300),
    });
    expect(String(long.rationale).length).toBeLessThanOrEqual(240);
    expect(String(long.rationale).endsWith("…")).toBe(true);
  });

  it("declares optional tool arguments as nullable for provider validation", () => {
    const typeOf = (tool: keyof typeof TOOL_SCHEMAS, key: string) => {
      const schema = TOOL_SCHEMAS[tool] as {
        properties?: Record<string, { type?: unknown }>;
      };
      return schema.properties?.[key]?.type;
    };

    expect(typeOf("askUser", "options")).toEqual(["array", "null"]);
    expect(typeOf("findFreeSlots", "durationMin")).toEqual(["number", "null"]);
    expect(typeOf("finish", "itemIds")).toEqual(["array", "null"]);
    expect(typeOf("createEvent", "allDay")).toEqual(["boolean", "null"]);
    expect(typeOf("createEvent", "location")).toEqual(["string", "null"]);
    expect(typeOf("createEvent", "recurrence")).toEqual(["object", "null"]);
    expect(typeOf("createEvent", "rationale")).toBe("string");
    expect(
      (TOOL_SCHEMAS.createEvent as { required?: string[] }).required,
    ).toContain("rationale");
    expect(typeOf("addPreference", "domain")).toEqual(["string", "null"]);

    const itemsTypeOf = (tool: keyof typeof TOOL_SCHEMAS, key: string) => {
      const schema = TOOL_SCHEMAS[tool] as {
        properties?: Record<string, { items?: { type?: unknown } }>;
      };
      return schema.properties?.[key]?.items?.type;
    };
    expect(itemsTypeOf("askUser", "options")).toEqual(["string", "null"]);
    expect(itemsTypeOf("finish", "itemIds")).toEqual(["string", "null"]);

    const recurrence = (TOOL_SCHEMAS.createEvent as {
      properties: { recurrence: { properties: { rrule: { type?: unknown } } } };
    }).properties.recurrence;
    expect(recurrence.properties.rrule.type).toEqual(["string", "null"]);

    const domain = (TOOL_SCHEMAS.addPreference as {
      properties: { domain: { enum?: unknown[] } };
    }).properties.domain;
    expect(domain.enum).toContain(null);
  });
});

describe("model client", () => {
  it("parses a tool call and its usage", () => {
    const parsed = parseCompletion({
      choices: [
        {
          message: { content: null, tool_calls: [{ id: "c9", function: { name: "finish", arguments: '{"summary":"ok"}' } }] },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 4 },
    });
    expect(parsed.toolCalls[0]).toMatchObject({ id: "c9", name: "finish", arguments: { summary: "ok" } });
    expect(parsed.tokensIn).toBe(12);
    expect(parsed.tokensOut).toBe(4);
    expect(parsed.usageReported).toBe(true);
  });

  it("keeps the provider's code even when the error body exceeds the shown limit", async () => {
    const client = new OpenAICompatibleClient({
      baseUrl: "https://example.test/v1",
      apiKey: "test",
      model: "test-model",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: { message: "x".repeat(4_000), code: "output_parse_failed" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    });

    await expect(client.complete([], [])).rejects.toMatchObject({
      status: 400,
      code: "output_parse_failed",
    });
  });

  it("marks a completion without a usage block as unreported", () => {
    const parsed = parseCompletion({ choices: [{ message: { content: "ok" } }] });
    expect(parsed.usageReported).toBe(false);
  });

  it("keeps malformed arguments as a retryable error", () => {
    const parsed = parseCompletion({
      choices: [{ message: { content: null, tool_calls: [{ id: "c1", function: { name: "x", arguments: "{oops" } }] } }],
    });
    expect(parsed.toolCalls[0].parseError).toMatch(/not JSON/);
  });
});

describe("tool loop", () => {
  it("dispatches a write, then finishes with the model's summary", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({
          toolCalls: [
            toolCall("createEvent", {
              title: "Flight",
              start: NOW,
              end: NOW + HOUR,
              rationale: "The confirmation names this departure.",
            }),
          ],
          tokensIn: 100,
          tokensOut: 20,
        }),
        reply({ toolCalls: [toolCall("finish", { summary: "Added the flight.", itemIds: ["i1"] }, "c2")] }),
      ]),
      tools: tools(),
      system: "system",
      goal: "add the flight",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "applied", applied: true, proposalId: "p1" };
      },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("create_event");
    expect(actions[0].rationale).toBe("The confirmation names this departure.");
    expect(result).toMatchObject({
      summary: "Added the flight.",
      citations: ["i1"],
      writes: 1,
      status: "ok",
      tokensIn: 110,
      tokensOut: 25,
    });
  });

  it("refuses a write without a rationale before dispatch", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("createTask", { title: "Finish", rationale: null })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "No change." }, "c2")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false };
      },
    });

    expect(actions).toHaveLength(0);
    expect(result.writes).toBe(0);
  });

  it("dispatches an askUser with null options as an empty list", async () => {
    const actions: ProposedAction[] = [];
    await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("askUser", { question: "When?", options: null })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "Asked." }, "c2")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false };
      },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      kind: "question",
      payload: { question: "When?", options: [] },
    });
  });

  it("dispatches a task with no date", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("createTask", { title: "Finish the report" })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "Added the task." }, "c2")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "finish the report",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false, proposalId: "p1" };
      },
    });

    expect(actions[0]).toMatchObject({
      kind: "create_task",
      payload: { title: "Finish the report" },
      rationale: "Test rationale.",
    });
    expect(result.writes).toBe(1);
  });

  it("does not abort when the model keeps asking after the clarification", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("askUser", { question: "1?" })] }),
        reply({ toolCalls: [toolCall("askUser", { question: "2?" }, "c2")] }),
        reply({ toolCalls: [toolCall("askUser", { question: "3?" }, "c3")] }),
        reply({
          toolCalls: [
            toolCall("createEvent", { title: "Study", start: NOW, end: NOW + HOUR }, "c4"),
          ],
        }),
        reply({ toolCalls: [toolCall("finish", { summary: "Chose a slot." }, "c5")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      allowQuestions: false,
      dispatch: async (action) => {
        actions.push(action);
        return { message: "applied", applied: true, proposalId: "p1" };
      },
    });

    expect(actions.map((action) => action.kind)).toEqual(["create_event"]);
    expect(result.summary).toBe("Chose a slot.");
    expect(result.status).toBe("ok");
  });

  it("keeps every explicitly named time in a multi-item request", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({
          toolCalls: [
            toolCall("createEvent", {
              title: "Study block",
              start: NOW + HOUR,
              end: NOW + 2 * HOUR,
            }),
          ],
        }),
        reply({
          toolCalls: [
            toolCall(
              "createEvent",
              { title: "Study block", start: NOW + 6 * HOUR, end: NOW + 7 * HOUR },
              "c2",
            ),
          ],
        }),
        reply({ toolCalls: [toolCall("finish", { summary: "Added both blocks." }, "c3")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "two study blocks monday at 9am and monday at 2pm",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false, proposalId: `p${actions.length}` };
      },
    });

    expect(actions).toHaveLength(2);
    expect(result.writes).toBe(2);
  });

  it("retries a rejected generation before any action is recorded", async () => {
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        if (calls === 1) throw new ModelError("bad generation", 400, "tool_use_failed");
        if (calls === 2) {
          return reply({
            toolCalls: [toolCall("createEvent", { title: "Study", start: NOW, end: NOW + HOUR })],
          });
        }
        return reply({ toolCalls: [toolCall("finish", { summary: "Added it." }, "c2")] });
      },
    };
    const result = await runToolLoop({
      client,
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "queued", applied: false, proposalId: "p1" }),
    });

    expect(calls).toBe(3);
    expect(result.writes).toBe(1);
    expect(result.status).toBe("ok");
  });

  it("unwraps a finish summary the model encoded as JSON", async () => {
    const result = await runToolLoop({
      client: scripted([
        reply({
          toolCalls: [
            toolCall("finish", {
              summary: JSON.stringify({ itemIds: ["i1"], summary: "Created it." }),
            }),
          ],
        }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "ok", applied: true }),
    });

    expect(result.summary).toBe("Created it.");
    expect(result.citations).toEqual(["i1"]);
  });

  it("turns a plain-text question JSON into a question card", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({
          content: JSON.stringify({
            question: "Which day works?",
            options: ["Tuesday", "Thursday"],
          }),
        }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false, proposalId: "p1" };
      },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      kind: "question",
      payload: { question: "Which day works?", options: ["Tuesday", "Thursday"] },
      rationale: "The request needs one answer before Tempo can continue.",
    });
    expect(result.summary).toMatch(/Asked a question/);
  });

  it("unwraps a plain-text closing that is the finish JSON", async () => {
    const result = await runToolLoop({
      client: scripted([
        reply({ content: JSON.stringify({ summary: "Created it.", itemIds: ["i1"] }) }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "ok", applied: true }),
    });

    expect(result.summary).toBe("Created it.");
    expect(result.citations).toEqual(["i1"]);
  });

  it("removes askUser once the request has had its one clarification", async () => {
    let names: string[] = [];
    const client: ModelClient = {
      model: "test-model",
      async complete(_messages, specs) {
        names = specs.map((spec) => spec.name);
        return reply({ content: "Picked a time." });
      },
    };
    const result = await runToolLoop({
      client,
      tools: tools(),
      system: "s",
      goal: "g",
      allowQuestions: false,
      dispatch: async () => ({ message: "x", applied: false }),
    });

    expect(names).not.toContain("askUser");
    expect(result.summary).toBe("Picked a time.");
  });

  it("refuses a question after the clarification and keeps going", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("askUser", { question: "When?" })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "Used a default." }, "c2")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      allowQuestions: false,
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false };
      },
    });

    expect(actions).toHaveLength(0);
    expect(result.summary).toBe("Used a default.");
    expect(result.writes).toBe(0);
  });

  it("queues only the first of two questions in one batch", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([
        reply({
          toolCalls: [
            toolCall("askUser", { question: "A?" }, "c1"),
            toolCall("askUser", { question: "B?" }, "c2"),
          ],
        }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false, proposalId: "p" };
      },
    });

    expect(actions).toHaveLength(1);
    expect(actions[0].payload.question).toBe("A?");
    expect(result.writes).toBe(1);
  });

  it("reports what it recorded when the model closes with nothing to do", async () => {
    const result = await runToolLoop({
      client: scripted([
        reply({
          toolCalls: [toolCall("createEvent", { title: "Flight", start: NOW, end: NOW + HOUR })],
        }),
        reply({ content: "Nothing to do." }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "applied", applied: true, proposalId: "p1" }),
    });

    expect(result.summary).toBe("Recorded 1 proposal.");
  });

  it("ends the run when the model asks a question", async () => {
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        return reply({ toolCalls: [toolCall("askUser", { question: "When?", options: [] })] });
      },
    };
    const result = await runToolLoop({
      client,
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "queued", applied: false, proposalId: "p1" }),
    });

    // A question is the end of the run: asking for a closing completion is
    // what Groq rejected with output_parse_failed.
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", writes: 1 });
    expect(result.summary).toMatch(/question/i);
  });

  it("uses the model's own summary when a question and finish arrive together", async () => {
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        return reply({
          toolCalls: [
            toolCall("askUser", { question: "When?", options: [] }, "c1"),
            toolCall("finish", { summary: "Asked when." }, "c2"),
          ],
        });
      },
    };
    const result = await runToolLoop({
      client,
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "queued", applied: false, proposalId: "p1" }),
    });

    expect(calls).toBe(1);
    expect(result.summary).toBe("Asked when.");
  });

  it("refuses a question past the write cap instead of queueing it", async () => {
    const actions: ProposedAction[] = [];
    const result = await runToolLoop({
      client: scripted([reply({ toolCalls: [toolCall("askUser", { question: "When?" })] })]),
      tools: tools(),
      system: "s",
      goal: "g",
      maxWrites: 0,
      dispatch: async (action) => {
        actions.push(action);
        return { message: "queued", applied: false };
      },
    });

    expect(actions).toHaveLength(0);
    expect(result).toMatchObject({ writes: 0, status: "capped" });
  });

  it("keeps recorded proposals when the provider rejects the closing message", async () => {
    let calls = 0;
    const client: ModelClient = {
      model: "test-model",
      async complete() {
        calls += 1;
        if (calls === 1) {
          return reply({
            toolCalls: [toolCall("createEvent", { title: "Flight", start: NOW, end: NOW + HOUR })],
          });
        }
        throw new ModelError(
          "The model returned 400: output_parse_failed",
          400,
          "output_parse_failed",
        );
      },
    };
    const result = await runToolLoop({
      client,
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "applied", applied: true, proposalId: "p1" }),
    });

    expect(result).toMatchObject({ status: "ok", writes: 1 });
    expect(result.summary).toMatch(/1 proposal/);
  });

  it("still fails when the provider rejects the only completion", async () => {
    await expect(
      runToolLoop({
        client: {
          model: "test-model",
          async complete() {
            throw new ModelError(
              "The model returned 400: output_parse_failed",
              400,
              "output_parse_failed",
            );
          },
        },
        tools: tools(),
        system: "s",
        goal: "g",
        dispatch: async () => ({ message: "x", applied: true }),
      }),
    ).rejects.toThrow(/output_parse_failed/);
  });

  it("feeds a rejected tool call back and lets the model recover", async () => {
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("createEvent", { title: "x", start: NOW, end: NOW - 1 })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "Asked instead." }, "c2")] }),
      ]),
      tools: tools(),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "x", applied: false }),
    });
    expect(result.status).toBe("ok");
    expect(result.writes).toBe(0);
  });

  it("stops after three unusable calls", async () => {
    await expect(
      runToolLoop({
        client: scripted([
          reply({ toolCalls: [toolCall("nope", {}, "c1")] }),
          reply({ toolCalls: [toolCall("nope", {}, "c2")] }),
          reply({ toolCalls: [toolCall("nope", {}, "c3")] }),
        ]),
        tools: tools(),
        system: "s",
        goal: "g",
        dispatch: async () => ({ message: "x", applied: false }),
      }),
    ).rejects.toThrow(/unusable tool calls/);
  });

  it("caps writes instead of letting one run flood the queue", async () => {
    const create = () => reply({ toolCalls: [toolCall("createEvent", { title: "x", start: NOW, end: NOW + HOUR })] });
    const result = await runToolLoop({
      client: scripted([create(), create(), create()]),
      tools: tools(),
      system: "s",
      goal: "g",
      maxWrites: 2,
      dispatch: async () => ({ message: "ok", applied: true }),
    });
    expect(result.writes).toBe(2);
    expect(result.status).toBe("capped");
  });

  it("cannot write during a read-only run", async () => {
    const result = await runToolLoop({
      client: scripted([
        reply({ toolCalls: [toolCall("createEvent", { title: "x", start: NOW, end: NOW + HOUR })] }),
        reply({ toolCalls: [toolCall("finish", { summary: "Read only." }, "c2")] }),
      ]),
      tools: tools(true),
      system: "s",
      goal: "g",
      dispatch: async () => ({ message: "should not happen", applied: true }),
    });
    expect(result.writes).toBe(0);
    expect(result.summary).toBe("Read only.");
  });
});

describe("learning from edits", () => {
  function edited(id: string, fromMinutes: number, toMinutes: number): Proposal {
    return proposal({
      id,
      status: "accepted",
      payload: { title: "Focus", start: NOW, end: NOW + fromMinutes * 60_000 },
      applied: { title: "Focus", start: NOW, end: NOW + toMinutes * 60_000 },
    });
  }

  it("needs three edits before suggesting anything", () => {
    expect(preferenceCandidates([edited("a", 60, 30), edited("b", 60, 30)])).toHaveLength(0);
    const candidates = preferenceCandidates([edited("a", 60, 30), edited("b", 60, 30), edited("c", 60, 30)]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].statement).toMatch(/30 minutes/);
    expect(candidates[0].evidence).toHaveLength(3);
  });

  it("learns from an auto-applied row the user corrected", () => {
    const corrected = (id: string): Proposal => ({
      ...edited(id, 60, 30),
      status: "auto_applied",
      correctedAt: NOW,
    });
    const candidates = preferenceCandidates([
      corrected("a"),
      corrected("b"),
      corrected("c"),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].statement).toMatch(/30 minutes/);
  });

  it("does not re-propose a preference the user already has", () => {
    const existing = [
      {
        id: "pref",
        domain: "duration",
        statement: "default new events to 30 minutes",
        evidenceCount: 3,
        evidenceProposalIds: [],
        status: "active",
        origin: "extracted",
        createdAt: NOW,
      },
    ] as Preference[];
    const rows = newPreferenceRows(
      [{ key: "k", domain: "duration", statement: "default new events to 30 minutes", evidence: ["a", "b", "c"] }],
      existing,
      NOW,
    );
    expect(rows).toHaveLength(0);
  });
});

describe("prompt", () => {
  it("includes active preferences, not proposed ones, and the injected now", () => {
    const prompt = buildSystemPrompt({
      now: NOW,
      timezone: "UTC",
      preferences: [
        {
          id: "1",
          domain: "duration",
          statement: "default new events to 30 minutes",
          evidenceCount: 4,
          evidenceProposalIds: [],
          status: "active",
          origin: "extracted",
          createdAt: NOW,
        },
        {
          id: "2",
          domain: "other",
          statement: "unconfirmed taste",
          evidenceCount: 1,
          evidenceProposalIds: [],
          status: "proposed",
          origin: "extracted",
          createdAt: NOW,
        },
      ],
    });
    expect(prompt).toContain("default new events to 30 minutes");
    expect(prompt).not.toContain("unconfirmed taste");
    expect(prompt).toContain("2027-03-03");
  });

  it("carries a question's answer and the original request into the next run", () => {
    const message = buildAnswerMessage({
      question: "Which evenings work?",
      answer: "Tuesdays and Thursdays at 7",
      original: "schedule study time for my exams",
    });
    expect(message).toContain("ORIGINAL REQUEST: schedule study time for my exams");
    expect(message).toContain("QUESTION: Which evenings work?");
    expect(message).toContain("ANSWER: Tuesdays and Thursdays at 7");
    expect(message).toContain("Do not ask another question");
  });

  it("puts an explicit local calendar and epoch in the goal", () => {
    const message = buildRunMessage({
      goal: "dentist next tuesday",
      items: [],
      now: NOW,
      timezone: "UTC",
    });
    expect(message).toContain("CALENDAR:");
    expect(message).toContain("2027");
    expect(message).toContain(`NOW_MS: ${NOW}`);
  });

  it("tells the model to assume sensible times instead of asking", () => {
    const prompt = buildSystemPrompt({ now: NOW, timezone: "UTC" });
    expect(prompt).toContain("an event lasts 60 minutes");
    expect(prompt).toContain("Ask at most one question");
  });

  it("asks for a one-sentence rationale on every write", () => {
    const prompt = buildSystemPrompt({ now: NOW, timezone: "UTC" });
    expect(prompt).toContain("Every write call includes a rationale");
    expect(prompt).toContain("one short sentence");
  });

  it("forbids another question once the request has been clarified", () => {
    const prompt = buildSystemPrompt({ now: NOW, timezone: "UTC", allowQuestions: false });
    expect(prompt).toContain("Do not call askUser");
  });

  it("leaves deleted rows out of the snapshot", () => {
    const snapshot = buildSnapshot(
      [item({ title: "Live" }), item({ id: "i2", title: "Gone", deletedAt: NOW })],
      NOW,
    );
    expect(snapshot).toContain("Live");
    expect(snapshot).not.toContain("Gone");
  });
});
