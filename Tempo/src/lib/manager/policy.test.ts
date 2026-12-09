import { describe, expect, it } from "vitest";
import {
  NEVER_AUTO_CLASSES,
  shouldAutoApply,
  thresholdFor,
  type PolicyInput,
} from "./policy";
import type { Verdict } from "./types";

const base: PolicyInput = {
  actionClass: "create_event_manual",
  confidence: 0.95,
  reversible: true,
  touchesUserData: false,
  conflicts: false,
  trustLevel: "auto",
};

const cases: Array<{ name: string; input: PolicyInput; expected: Verdict }> = [
  { name: "a trusted, reversible add", input: base, expected: "auto" },
  { name: "an irreversible change", input: { ...base, reversible: false }, expected: "ask" },
  { name: "an edit of the user's own row", input: { ...base, touchesUserData: true }, expected: "ask" },
  { name: "a double booking", input: { ...base, conflicts: true }, expected: "ask" },
  { name: "confidence below the bar", input: { ...base, confidence: 0.4 }, expected: "ask" },
  { name: "a class that has not earned trust", input: { ...base, trustLevel: "ask" }, expected: "ask" },
  { name: "exactly on the bar", input: { ...base, confidence: 0.7 }, expected: "auto" },
];

describe("shouldAutoApply", () => {
  it.each(cases)("$name", ({ input, expected }) => {
    expect(shouldAutoApply(input)).toBe(expected);
  });

  it("never promotes a hard-coded class, however trusted it looks", () => {
    for (const actionClass of NEVER_AUTO_CLASSES) {
      expect(shouldAutoApply({ ...base, actionClass, confidence: 1 })).toBe("never");
    }
  });

  it("treats a missing confidence as no confidence", () => {
    expect(shouldAutoApply({ ...base, confidence: Number.NaN })).toBe("ask");
  });

  it("holds email-sourced classes to a stricter bar", () => {
    expect(thresholdFor("create_event_from_email_explicit_datetime")).toBeGreaterThan(0.7);
    expect(
      shouldAutoApply({
        ...base,
        actionClass: "create_event_from_email_explicit_datetime",
        confidence: 0.75,
      }),
    ).toBe("ask");
    expect(
      shouldAutoApply({
        ...base,
        actionClass: "create_event_from_email_explicit_datetime",
        confidence: 0.85,
      }),
    ).toBe("auto");
  });

  it("checks the hard list before anything else", () => {
    expect(shouldAutoApply({ ...base, actionClass: "send_email", reversible: false })).toBe("never");
  });

  it("always asks for a question or a mailbox change, however trusted", () => {
    for (const kind of ["question", "label_email", "archive_email"] as const) {
      expect(shouldAutoApply({ ...base, kind, confidence: 1 })).toBe("ask");
    }
  });
});
