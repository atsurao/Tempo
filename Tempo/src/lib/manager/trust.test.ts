import { describe, expect, it } from "vitest";
import { ASKS_BEFORE_AUTO, nextTrust } from "./trust";

const CLASS = "create_event_from_email_explicit_datetime";

function accepts(row = nextTrust(undefined, CLASS, "accept", 1), times = 5) {
  let next = row;
  for (let index = 0; index < times; index += 1) next = nextTrust(next, CLASS, "accept", index + 2);
  return next;
}

describe("trust", () => {
  it("starts asking, with three asks queued", () => {
    const row = nextTrust(undefined, CLASS, "accept", 1);
    expect(row.level).toBe("ask");
    expect(row.asksRemaining).toBe(ASKS_BEFORE_AUTO - 1);
    expect(row.accepts).toBe(1);
  });

  it("promotes only after the asks run out and five clean accepts", () => {
    let row = nextTrust(undefined, CLASS, "accept", 1);
    for (let index = 0; index < 3; index += 1) row = nextTrust(row, CLASS, "accept", index + 2);
    expect(row.asksRemaining).toBe(0);
    expect(row.level).toBe("ask");

    expect(row.accepts).toBe(4);
    row = nextTrust(row, CLASS, "accept", 9);
    expect(row.accepts).toBe(5);
    expect(row.level).toBe("auto");
  });

  it("needs both conditions: the asks gone and five accepts", () => {
    let row = nextTrust(undefined, CLASS, "accept", 1);
    for (let index = 0; index < 3; index += 1) row = nextTrust(row, CLASS, "accept", index + 2);
    expect(row.accepts).toBe(4);
    expect(row.asksRemaining).toBe(0);
    expect(row.level).toBe("ask");

    const fifth = nextTrust(row, CLASS, "accept", 9);
    expect(fifth.accepts).toBe(5);
    expect(fifth.level).toBe("auto");
  });

  it("treats an edit as information, not evidence", () => {
    let row = nextTrust(undefined, CLASS, "accept", 1);
    for (let index = 0; index < 5; index += 1) row = nextTrust(row, CLASS, "edit", index + 2);
    expect(row.edits).toBe(5);
    expect(row.accepts).toBe(1);
    expect(row.level).toBe("ask");
  });

  it("demotes immediately on a reject", () => {
    const trusted = accepts();
    expect(trusted.level).toBe("auto");
    const rejected = nextTrust(trusted, CLASS, "reject", 99);
    expect(rejected.level).toBe("ask");
    expect(rejected.asksRemaining).toBe(ASKS_BEFORE_AUTO);
    expect(rejected.rejects).toBe(1);
  });

  it("keeps a pinned never row pinned through accepts and rejects", () => {
    const pinned = {
      ...accepts(),
      level: "never" as const,
      accepts: 0,
      rejects: 0,
      asksRemaining: ASKS_BEFORE_AUTO,
    };
    let row = nextTrust(pinned, CLASS, "accept", 10);
    for (let index = 0; index < 7; index += 1) row = nextTrust(row, CLASS, "accept", index + 11);
    expect(row.level).toBe("never");
    const rejected = nextTrust(row, CLASS, "reject", 99);
    expect(rejected.level).toBe("never");
  });

  it("never promotes a class that has ever been rejected", () => {
    let row = nextTrust(undefined, CLASS, "reject", 1);
    for (let index = 0; index < 10; index += 1) row = nextTrust(row, CLASS, "accept", index + 2);
    expect(row.level).toBe("ask");
  });
});
