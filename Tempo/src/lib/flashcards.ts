import type { Flashcard, FlashcardSection } from "../types";

/** Which side a study session shows first. */
export type FlashcardDirection = "question-first" | "answer-first";
/** Flip through the deck, or answer one of four choices. */
export type FlashcardMode = "flip" | "quiz";
/** Where a quiz finds wrong answers: the whole set, or the card's own topic. */
export type QuizChoiceSource = "set" | "topic";

/** A quiz needs the right answer plus three different wrong ones. */
export const MIN_QUIZ_ANSWERS = 4;

export interface QuizOption {
  id: string;
  label: string;
  correct: boolean;
}

export interface QuizQuestion {
  card: Flashcard;
  /** The side shown to the reader. */
  prompt: string;
  options: QuizOption[];
}

/** A card with a blank side is still being written, not ready to study. */
export function isCardReady(card: Flashcard): boolean {
  return card.term.trim().length > 0 && card.definition.trim().length > 0;
}

export function questionOf(card: Flashcard, direction: FlashcardDirection): string {
  return direction === "question-first" ? card.term : card.definition;
}

export function answerOf(card: Flashcard, direction: FlashcardDirection): string {
  return direction === "question-first" ? card.definition : card.term;
}

export function sideLabels(direction: FlashcardDirection): { front: string; back: string } {
  return direction === "question-first"
    ? { front: "Question", back: "Answer" }
    : { front: "Answer", back: "Question" };
}

/** Ready cards of one set, optionally limited to one section, in set order. */
export function studyCards(
  cards: readonly Flashcard[],
  setId: string,
  sectionId: string | null = null,
): Flashcard[] {
  return cards
    .filter(
      (card) =>
        card.setId === setId &&
        isCardReady(card) &&
        (sectionId == null || card.sectionId === sectionId),
    )
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/**
 * A quiz needs four different answers to choose from. Two cards that share an
 * answer would make two correct choices, so the check counts distinct answers.
 */
export function isQuizReady(
  cards: readonly Flashcard[],
  direction: FlashcardDirection = "question-first",
): boolean {
  const answers = new Set<string>();
  for (const card of cards) {
    if (!isCardReady(card)) continue;
    answers.add(answerOf(card, direction).trim().toLowerCase());
    if (answers.size >= MIN_QUIZ_ANSWERS) return true;
  }
  return false;
}

/**
 * The visual list order: sections in their order, then cards with no section.
 * Cards inside each group follow their own order, so an in-order deck reads
 * exactly like the list.
 */
export function deckCards(
  cards: readonly Flashcard[],
  sections: readonly FlashcardSection[],
): Flashcard[] {
  const place = new Map(sections.map((section, index) => [section.id, index]));
  const end = sections.length;
  const rank = (card: Flashcard) =>
    card.sectionId != null ? (place.get(card.sectionId) ?? end) : end;
  return [...cards].sort(
    (a, b) => rank(a) - rank(b) || a.order - b.order || a.createdAt - b.createdAt,
  );
}

export interface FlashcardPlacement {
  id: string;
  sectionId: string | null;
  order: number;
}

/**
 * Move one section before another and renumber the list from zero. `beforeId`
 * null appends it after every section. A null result means the order would not
 * change, so there is nothing to write.
 */
export function moveSectionOrder(
  sections: readonly FlashcardSection[],
  sectionId: string,
  beforeId: string | null,
): FlashcardSection[] | null {
  const from = sections.findIndex((section) => section.id === sectionId);
  if (from < 0) return null;
  const rest = sections.filter((section) => section.id !== sectionId);
  const at =
    beforeId == null
      ? rest.length
      : rest.findIndex((section) => section.id === beforeId);
  if (at < 0) return null;
  const next = [...rest.slice(0, at), sections[from], ...rest.slice(at)];
  if (next.every((section, index) => section.id === sections[index]?.id)) return null;
  return next.map((section, order) => ({ ...section, order }));
}

/**
 * Move one card to a section and position, then number each section from zero.
 * `beforeId` places it above that card; null appends to the section. The
 * returned rows are ready to write in one transaction.
 */
export function moveCardPlacements(
  groups: readonly { id: string | null; cards: readonly Flashcard[] }[],
  cardId: string,
  targetSectionId: string | null,
  beforeId: string | null,
): FlashcardPlacement[] {
  if (beforeId === cardId) return [];
  const source = groups.find((group) => group.cards.some((card) => card.id === cardId));
  const target = groups.find((group) => group.id === targetSectionId);
  if (!source || !target) return [];

  const next = groups.map((group) => ({ id: group.id, cards: [...group.cards] }));
  const from = next.find((group) => group.id === source.id)!;
  const [card] = from.cards.splice(
    from.cards.findIndex((row) => row.id === cardId),
    1,
  );
  const to = next.find((group) => group.id === targetSectionId)!;
  const at = beforeId ? to.cards.findIndex((row) => row.id === beforeId) : -1;
  to.cards.splice(at >= 0 ? at : to.cards.length, 0, card);

  return next.flatMap((group) =>
    group.cards.map((row, order) => ({
      id: row.id,
      sectionId: group.id,
      order,
    })),
  );
}

/** Move one item to the end. The caller's array is never reordered. */
export function moveItemToEnd<T>(items: readonly T[], index: number): T[] {
  if (index < 0 || index >= items.length - 1) return [...items];
  const next = [...items];
  const [item] = next.splice(index, 1);
  next.push(item);
  return next;
}

/** Copy, then Fisher–Yates. The caller's array is never reordered. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [next[index], next[swap]] = [next[swap], next[index]];
  }
  return next;
}

/**
 * Cards that may supply wrong answers for one card. A topic is the card's
 * section; cards outside every section form their own topic. "Set" uses every
 * ready card, even when the quiz itself only asks about one section.
 */
export function quizChoicePool(
  card: Flashcard,
  setCards: readonly Flashcard[],
  source: QuizChoiceSource,
): Flashcard[] {
  if (source === "set") return [...setCards];
  return setCards.filter((other) => other.sectionId === card.sectionId);
}

/**
 * True when every card in the quiz scope can get one right answer and three
 * different wrong ones from the chosen source. Same-topic quizzes need four
 * different answers in each topic, not only across the whole set.
 */
export function canQuizFrom(
  scopeCards: readonly Flashcard[],
  setCards: readonly Flashcard[],
  direction: FlashcardDirection = "question-first",
  source: QuizChoiceSource = "set",
): boolean {
  if (scopeCards.length === 0) return false;
  return scopeCards.every((card) =>
    isQuizReady(quizChoicePool(card, setCards, source), direction),
  );
}

/**
 * Build one multiple-choice question: the right answer plus three wrong ones
 * from the choice pool. Wrong answers must differ from the right one and from
 * each other, or a question would have more than one correct choice.
 * Returns null when the pool cannot supply three different wrong answers.
 */
export function buildQuizQuestion(
  card: Flashcard,
  pool: readonly Flashcard[],
  direction: FlashcardDirection = "question-first",
  random: () => number = Math.random,
): QuizQuestion | null {
  const correct = answerOf(card, direction).trim();
  if (!correct) return null;

  const seen = new Set([correct.toLowerCase()]);
  const wrong: string[] = [];
  for (const other of shuffle(pool, random)) {
    if (other.id === card.id) continue;
    const answer = answerOf(other, direction).trim();
    if (!answer) continue;
    const key = answer.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    wrong.push(answer);
    if (wrong.length === 3) break;
  }
  if (wrong.length < 3) return null;

  const options: QuizOption[] = shuffle(
    [
      { id: "correct", label: correct, correct: true },
      ...wrong.map((label, index) => ({
        id: `wrong-${index}`,
        label,
        correct: false,
      })),
    ],
    random,
  );

  return { card, prompt: questionOf(card, direction).trim(), options };
}

/** Percent of answered questions that were right; 0 when none were answered. */
export function quizPercent(correct: number, answered: number): number {
  if (answered <= 0) return 0;
  return Math.round((correct / answered) * 100);
}
