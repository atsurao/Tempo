import { describe, expect, it } from "vitest";
import type { Flashcard } from "../types";
import {
  answerOf,
  buildQuizQuestion,
  canQuizFrom,
  deckCards,
  isCardReady,
  isQuizReady,
  moveCardPlacements,
  moveItemToEnd,
  moveSectionOrder,
  questionOf,
  quizChoicePool,
  quizPercent,
  shuffle,
  sideLabels,
  studyCards,
} from "./flashcards";

const card = (id: string, term: string, definition: string, patch: Partial<Flashcard> = {}): Flashcard => ({
  id,
  setId: "set_1",
  sectionId: null,
  term,
  definition,
  order: 0,
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});

const pool = [
  card("a", "Mitochondria", "Powerhouse of the cell"),
  card("b", "Ribosome", "Builds proteins"),
  card("c", "Nucleus", "Holds the DNA"),
  card("d", "Vacuole", "Stores water"),
  card("e", "Chloroplast", "Captures light"),
];

describe("flashcard sides", () => {
  it("shows the term first, then the definition", () => {
    const cell = pool[0];
    expect(questionOf(cell, "question-first")).toBe("Mitochondria");
    expect(answerOf(cell, "question-first")).toBe("Powerhouse of the cell");
    expect(questionOf(cell, "answer-first")).toBe("Powerhouse of the cell");
    expect(answerOf(cell, "answer-first")).toBe("Mitochondria");
    expect(sideLabels("question-first")).toEqual({ front: "Question", back: "Answer" });
  });

  it("treats a card with a blank side as unfinished", () => {
    expect(isCardReady(card("x", "Word", "  "))).toBe(false);
    expect(isCardReady(card("x", "Word", "Meaning"))).toBe(true);
  });
});

describe("studyCards", () => {
  it("keeps one set, drops blank cards and sorts by order", () => {
    const rows = [
      card("b", "B", "Second", { order: 2 }),
      card("a", "A", "First", { order: 1 }),
      card("blank", "C", "", { order: 3 }),
      card("other", "D", "Elsewhere", { setId: "set_2" }),
    ];
    expect(studyCards(rows, "set_1").map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("limits a session to one section", () => {
    const rows = [
      card("a", "A", "First", { sectionId: "section_1" }),
      card("b", "B", "Second", { sectionId: "section_2" }),
      card("c", "C", "Third"),
    ];
    expect(studyCards(rows, "set_1", "section_1").map((row) => row.id)).toEqual(["a"]);
    expect(studyCards(rows, "set_1", null).map((row) => row.id)).toEqual(["a", "b", "c"]);
  });
});

describe("list order", () => {
  const sections = [
    { id: "section_1", name: "Cell parts", order: 0 },
    { id: "section_2", name: "Functions", order: 1 },
  ];

  it("reads sections first, then each section's cards, then no section", () => {
    const rows = [
      card("loose", "Loose", "No section", { order: 0 }),
      card("second", "Second", "In two", { order: 1, sectionId: "section_2" }),
      card("first", "First", "In one", { order: 5, sectionId: "section_1" }),
      card("middle", "Middle", "In two", { order: 0, sectionId: "section_2" }),
    ];
    expect(deckCards(rows, sections).map((row) => row.id)).toEqual([
      "first",
      "middle",
      "second",
      "loose",
    ]);
    // A saved section order also moves the in-order study deck with it.
    expect(deckCards(rows, [...sections].reverse()).map((row) => row.id)).toEqual([
      "middle",
      "second",
      "first",
      "loose",
    ]);
  });

  it("moves a section before another and renumbers it", () => {
    const list = [
      { id: "section_1", name: "One", order: 0 },
      { id: "section_2", name: "Two", order: 1 },
      { id: "section_3", name: "Three", order: 2 },
    ];
    expect(moveSectionOrder(list, "section_3", "section_1")?.map((row) => row.id)).toEqual([
      "section_3",
      "section_1",
      "section_2",
    ]);
    expect(
      moveSectionOrder(list, "section_1", "section_3")?.map((row) => ({
        id: row.id,
        order: row.order,
      })),
    ).toEqual([
      { id: "section_2", order: 0 },
      { id: "section_1", order: 1 },
      { id: "section_3", order: 2 },
    ]);
  });

  it("moves a section to the end and ignores a no-op", () => {
    const list = [
      { id: "section_1", name: "One", order: 0 },
      { id: "section_2", name: "Two", order: 1 },
      { id: "section_3", name: "Three", order: 2 },
    ];
    expect(moveSectionOrder(list, "section_1", null)?.map((row) => row.id)).toEqual([
      "section_2",
      "section_3",
      "section_1",
    ]);
    expect(moveSectionOrder(list, "section_3", null)).toBeNull();
    expect(moveSectionOrder(list, "section_2", "section_2")).toBeNull();
    expect(moveSectionOrder(list, "missing", null)).toBeNull();
    expect(moveSectionOrder(list, "section_1", "missing")).toBeNull();
  });

  it("moves a card before another card in a new section", () => {
    const groups = [
      { id: "section_1", cards: [card("a", "A", "1"), card("b", "B", "2")] },
      { id: "section_2", cards: [card("c", "C", "3")] },
      { id: null, cards: [card("d", "D", "4")] },
    ];
    const moved = moveCardPlacements(groups, "d", "section_1", "b");
    expect(moved).toEqual([
      { id: "a", sectionId: "section_1", order: 0 },
      { id: "d", sectionId: "section_1", order: 1 },
      { id: "b", sectionId: "section_1", order: 2 },
      { id: "c", sectionId: "section_2", order: 0 },
    ]);
  });

  it("appends into an empty section and can return a card to no section", () => {
    const groups = [
      { id: "section_1", cards: [card("a", "A", "1")] },
      { id: "section_2", cards: [card("b", "B", "2")] },
      { id: "section_3", cards: [] },
      { id: null, cards: [] },
    ];
    expect(moveCardPlacements(groups, "a", "section_3", null)).toEqual([
      { id: "b", sectionId: "section_2", order: 0 },
      { id: "a", sectionId: "section_3", order: 0 },
    ]);
    expect(moveCardPlacements(groups, "b", null, null)).toEqual([
      { id: "a", sectionId: "section_1", order: 0 },
      { id: "b", sectionId: null, order: 0 },
    ]);
  });

  it("ignores a card dropped on itself", () => {
    const groups = [{ id: null, cards: [pool[0]] }];
    expect(moveCardPlacements(groups, "a", null, "a")).toEqual([]);
    expect(moveCardPlacements(groups, "missing", null, null)).toEqual([]);
  });
});

describe("quiz choices", () => {
  it("needs four different answers", () => {
    expect(isQuizReady(pool.slice(0, 4))).toBe(true);
    expect(isQuizReady(pool.slice(0, 3))).toBe(false);
    const twins = [pool[0], pool[1], pool[2], card("f", "Copy", "POWERHOUSE of the cell")];
    expect(isQuizReady(twins)).toBe(false);
  });

  it("offers one correct answer and three different wrong ones", () => {
    const question = buildQuizQuestion(pool[0], pool, "question-first", () => 0.5);
    expect(question).not.toBeNull();
    expect(question!.prompt).toBe("Mitochondria");
    expect(question!.options).toHaveLength(4);
    expect(question!.options.filter((option) => option.correct)).toHaveLength(1);
    expect(question!.options.find((option) => option.correct)?.label).toBe(
      "Powerhouse of the cell",
    );
    expect(new Set(question!.options.map((option) => option.label)).size).toBe(4);
    expect(question!.options.every((option) => option.label !== "Mitochondria")).toBe(true);
  });

  it("swaps the answers when the definition comes first", () => {
    const question = buildQuizQuestion(pool[1], pool, "answer-first", () => 0.5);
    expect(question!.prompt).toBe("Builds proteins");
    expect(question!.options.find((option) => option.correct)?.label).toBe("Ribosome");
  });

  it("refuses a deck with only three answers", () => {
    expect(buildQuizQuestion(pool[0], pool.slice(0, 3))).toBeNull();
  });

  it("never repeats a wrong answer", () => {
    const duplicate = [pool[0], pool[1], pool[2], pool[3], card("f", "Repeat", "Stores water")];
    const question = buildQuizQuestion(pool[0], duplicate, "question-first", () => 0.5);
    expect(question).not.toBeNull();
    expect(new Set(question!.options.map((option) => option.label)).size).toBe(4);
  });
});

describe("quiz answer sources", () => {
  const sectioned = [
    card("a", "Mitochondria", "Powerhouse of the cell", { sectionId: "cells" }),
    card("b", "Ribosome", "Builds proteins", { sectionId: "cells" }),
    card("c", "Nucleus", "Holds the DNA", { sectionId: "cells" }),
    card("d", "Vacuole", "Stores water", { sectionId: "cells" }),
    card("e", "Chloroplast", "Captures light", { sectionId: "plants" }),
    card("f", "Root", "Takes in water", { sectionId: "plants" }),
    card("g", "Stem", "Supports the plant", { sectionId: "plants" }),
    card("h", "Leaf", "Makes food", { sectionId: "plants" }),
    card("i", "Loose", "No section", { sectionId: null }),
  ];

  it("uses every ready card for a whole-set quiz", () => {
    expect(quizChoicePool(sectioned[0], sectioned, "set")).toHaveLength(sectioned.length);
  });

  it("uses only the same section for a topic quiz", () => {
    expect(quizChoicePool(sectioned[0], sectioned, "topic").map((row) => row.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(quizChoicePool(sectioned[4], sectioned, "topic").map((row) => row.id)).toEqual([
      "e",
      "f",
      "g",
      "h",
    ]);
  });

  it("treats cards outside every section as one topic", () => {
    expect(
      quizChoicePool(sectioned[8], sectioned, "topic").map((row) => row.id),
    ).toEqual(["i"]);
  });

  it("allows a small scope when the whole set has enough answers", () => {
    expect(canQuizFrom(sectioned.slice(0, 3), sectioned, "question-first", "set")).toBe(
      true,
    );
    expect(
      canQuizFrom(sectioned.slice(0, 3), sectioned, "question-first", "topic"),
    ).toBe(true);
    expect(
      canQuizFrom([sectioned[8]], sectioned, "question-first", "topic"),
    ).toBe(false);
  });

  it("allows same-topic choices when each topic has four answers", () => {
    expect(canQuizFrom(sectioned.slice(0, 4), sectioned, "question-first", "topic")).toBe(
      true,
    );
    expect(canQuizFrom(sectioned.slice(4, 8), sectioned, "question-first", "topic")).toBe(
      true,
    );
  });

  it("checks every topic in an all-cards scope", () => {
    expect(
      canQuizFrom(sectioned, sectioned, "question-first", "topic"),
    ).toBe(false);
    expect(canQuizFrom(sectioned, sectioned, "question-first", "set")).toBe(true);
  });

  it("rechecks the four answers when the prompt side changes", () => {
    const repeatedTerms = [
      card("a", "Same", "Alpha"),
      card("b", "Same", "Beta"),
      card("c", "Same", "Gamma"),
      card("d", "Same", "Delta"),
    ];
    expect(canQuizFrom(repeatedTerms, repeatedTerms, "question-first", "set")).toBe(
      true,
    );
    expect(canQuizFrom(repeatedTerms, repeatedTerms, "answer-first", "set")).toBe(
      false,
    );
  });

  it("builds wrong choices from the chosen pool", () => {
    const question = buildQuizQuestion(
      sectioned[0],
      quizChoicePool(sectioned[0], sectioned, "topic"),
      "question-first",
      () => 0.5,
    );
    expect(question).not.toBeNull();
    expect(question!.options.map((option) => option.label)).not.toContain("Captures light");
  });
});

describe("quiz skip", () => {
  it("moves a card to the end without changing the source", () => {
    const order = ["a", "b", "c", "d"];
    expect(moveItemToEnd(order, 1)).toEqual(["a", "c", "d", "b"]);
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves the last card and missing indexes in place", () => {
    expect(moveItemToEnd(["a", "b"], 1)).toEqual(["a", "b"]);
    expect(moveItemToEnd(["a"], 0)).toEqual(["a"]);
    expect(moveItemToEnd(["a"], 3)).toEqual(["a"]);
    expect(moveItemToEnd([], 0)).toEqual([]);
  });
});

describe("study helpers", () => {
  it("shuffles a copy", () => {
    const source = [1, 2, 3, 4];
    const result = shuffle(source, () => 0.5);
    expect(result).toHaveLength(4);
    expect([...result].sort()).toEqual(source);
    expect(source).toEqual([1, 2, 3, 4]);
  });

  it("reports a score without dividing by zero", () => {
    expect(quizPercent(3, 4)).toBe(75);
    expect(quizPercent(0, 0)).toBe(0);
  });
});
