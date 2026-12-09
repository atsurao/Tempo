import { describe, expect, it } from "vitest";
import type { Item } from "../../types";
import type { Proposal } from "./types";
import { editFieldsFor, editsFromFields, localInput } from "./uiEdit";

const NOW = new Date(2027, 2, 3, 9, 0).getTime();

function item(patch: Partial<Item> = {}): Item {
  return {
    id: "i1",
    type: "event",
    title: "Standup",
    location: "Room 2",
    start: NOW,
    end: NOW + 30 * 60_000,
    createdAt: NOW,
    updatedAt: NOW,
    status: "open",
    ...patch,
  } as Item;
}

function proposal(patch: Partial<Proposal> = {}): Proposal {
  return {
    id: "p1",
    kind: "update_item",
    actionClass: "update_item_manual",
    payload: { targetId: "i1", start: NOW + 60 * 60_000 },
    applied: null,
    rationale: "Moved to ten.",
    confidence: 0.9,
    sourceKind: "manual",
    sourceRef: null,
    status: "pending",
    undoPayload: null,
    createdAt: NOW,
    decidedAt: null,
    ...patch,
  };
}

describe("review-card edits", () => {
  it("prefills an update from the target item", () => {
    const fields = editFieldsFor(proposal(), item());
    expect(fields.title).toBe("Standup");
    expect(fields.location).toBe("Room 2");
    expect(fields.start).toBe(localInput(NOW + 60 * 60_000));
  });

  it("sends only the field the person changed, never blanking the title", () => {
    const target = item();
    const initial = editFieldsFor(proposal(), target);
    const edits = editsFromFields("update_item", initial, initial);
    expect(edits).toEqual({});

    const moved = editsFromFields("update_item", initial, {
      ...initial,
      start: localInput(NOW + 2 * 60 * 60_000),
    });
    expect(moved).toEqual({ start: NOW + 2 * 60 * 60_000 });
    expect(moved.title).toBeUndefined();
    expect(moved.location).toBeUndefined();
  });

  it("still sends the whole field set for a new event", () => {
    const fields = editFieldsFor(
      proposal({
        kind: "create_event",
        payload: { title: "Lunch", start: NOW, end: NOW + 3_600_000, location: "Cafe" },
      }),
      undefined,
    );
    const edits = editsFromFields("create_event", fields, fields);
    expect(edits).toMatchObject({
      title: "Lunch",
      start: NOW,
      end: NOW + 3_600_000,
      location: "Cafe",
    });
  });
});
