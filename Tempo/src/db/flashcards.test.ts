import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addFlashcardSection,
  clearAllData,
  createFlashcardSet,
  db,
  removeFlashcardSection,
  renameFlashcardSection,
  reorderFlashcardSections,
} from "./db";

async function setWithSections(names: string[]) {
  const set = await createFlashcardSet({ title: "Cell parts" });
  const sections = [];
  for (const name of names) {
    const section = await addFlashcardSection(set.id, name);
    if (!section) throw new Error("section was not created");
    sections.push(section);
  }
  return { set, sections };
}

describe("flashcard section order", () => {
  beforeAll(async () => {
    await db.open();
  });

  beforeEach(async () => {
    await db.syncDevice.clear();
    await clearAllData();
  });

  it("reorders the saved sections and renumbers them from zero", async () => {
    const { set, sections } = await setWithSections(["One", "Two"]);
    await reorderFlashcardSections(set.id, [sections[1].id, sections[0].id]);

    const saved = await db.flashcardSets.get(set.id);
    expect(
      saved?.sections.map((section) => ({
        id: section.id,
        name: section.name,
        order: section.order,
      })),
    ).toEqual([
      { id: sections[1].id, name: "Two", order: 0 },
      { id: sections[0].id, name: "One", order: 1 },
    ]);
  });

  it("keeps a current name when a reorder follows a rename", async () => {
    const { set, sections } = await setWithSections(["One", "Two"]);
    await renameFlashcardSection(set.id, sections[0].id, "Renamed");
    await reorderFlashcardSections(set.id, [sections[1].id, sections[0].id]);

    const saved = await db.flashcardSets.get(set.id);
    expect(
      saved?.sections.map((section) => ({ name: section.name, order: section.order })),
    ).toEqual([
      { name: "Two", order: 0 },
      { name: "Renamed", order: 1 },
    ]);
  });

  it("ignores a list that no longer matches the set", async () => {
    const { set, sections } = await setWithSections(["One", "Two"]);
    await reorderFlashcardSections(set.id, [sections[1].id]);
    await reorderFlashcardSections(set.id, [sections[1].id, "missing"]);

    const saved = await db.flashcardSets.get(set.id);
    expect(saved?.sections.map((section) => section.name)).toEqual(["One", "Two"]);
  });

  it("closes the order gap after a section is removed", async () => {
    const { set, sections } = await setWithSections(["One", "Two", "Three"]);
    await removeFlashcardSection(set.id, sections[1].id);

    const saved = await db.flashcardSets.get(set.id);
    expect(
      saved?.sections.map((section) => ({ name: section.name, order: section.order })),
    ).toEqual([
      { name: "One", order: 0 },
      { name: "Three", order: 1 },
    ]);
  });
});
