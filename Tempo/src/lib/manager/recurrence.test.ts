import { describe, expect, it } from "vitest";
import { shouldAutoApply } from "./policy";
import { createTools, type ProposedAction } from "./tools";
import { validateToolArgs } from "./validate";

const NOW = new Date(2027, 2, 3, 9, 0).getTime();

describe("recurring events from the manager", () => {
  it("validates an explicit rule and proposes it as a recurring class", async () => {
    const args = validateToolArgs("createEvent", {
      title: "Dentist",
      rationale: "The request says this repeats every three months.",
      start: NOW,
      end: NOW + 3_600_000,
      recurrence: { rrule: "FREQ=MONTHLY;INTERVAL=3" },
    });
    expect(args.recurrence).toEqual({ rrule: "FREQ=MONTHLY;INTERVAL=3" });

    const tools = createTools({ items: async () => [] });
    const action = (await tools.call("createEvent", args)) as ProposedAction;
    expect(action.actionClass).toBe("create_event_recurring");
    expect(action.payload.recurrence).toEqual({ rrule: "FREQ=MONTHLY;INTERVAL=3" });
  });

  it("rejects an empty rule instead of guessing one", () => {
    expect(() =>
      validateToolArgs("createEvent", {
        title: "Dentist",
        start: NOW,
        end: NOW + 3_600_000,
        recurrence: { rrule: "  " },
      }),
    ).toThrow(/rrule/);
    expect(() =>
      validateToolArgs("createEvent", {
        title: "Dentist",
        start: NOW,
        end: NOW + 3_600_000,
        recurrence: "FREQ=MONTHLY",
      }),
    ).toThrow(/recurrence/);
  });

  it("only allows the fields the review screen can show", () => {
    expect(() =>
      validateToolArgs("updateItem", {
        targetId: "i1",
        rationale: "The class was renamed.",
        patch: { title: "Calculus II", start: NOW },
      }),
    ).not.toThrow();
    expect(() =>
      validateToolArgs("updateItem", { targetId: "i1", patch: { deletedAt: NOW } }),
    ).toThrow(/not an editable/);
    expect(() =>
      validateToolArgs("updateItem", { targetId: "i1", patch: { id: "other" } }),
    ).toThrow(/not an editable/);
    expect(() =>
      validateToolArgs("updateItem", { targetId: "i1", patch: {} }),
    ).toThrow(/does not change/);
  });

  it("never applies a recurring series itself, whatever trust says", () => {
    expect(
      shouldAutoApply({
        kind: "create_event",
        actionClass: "create_event_recurring",
        confidence: 0.99,
        reversible: true,
        touchesUserData: false,
        conflicts: false,
        trustLevel: "auto",
      }),
    ).toBe("never");
  });
});
