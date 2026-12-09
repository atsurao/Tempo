import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Layers,
  ListChecks,
  RotateCcw,
  Trophy,
  X,
} from "lucide-react";
import type { Flashcard } from "../../types";
import { useFlashcards, useFlashcardSets } from "../../db/hooks";
import {
  answerOf,
  buildQuizQuestion,
  deckCards,
  isQuizReady,
  questionOf,
  quizPercent,
  shuffle,
  sideLabels,
  studyCards,
  type QuizOption,
  type QuizQuestion,
} from "../../lib/flashcards";
import { useUI } from "../../store/ui";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";

/**
 * A study session fills the window: a deck of stacked cards that flips and
 * files away, or a multiple-choice quiz. The side shown first, the mode, the
 * section and the order can all be changed without leaving the session.
 */
export function StudySession() {
  const study = useUI((s) => s.study);
  const closeStudy = useUI((s) => s.closeStudy);
  const setStudyMode = useUI((s) => s.setStudyMode);
  const setStudyDirection = useUI((s) => s.setStudyDirection);
  const setStudySection = useUI((s) => s.setStudySection);
  const setStudyShuffle = useUI((s) => s.setStudyShuffle);
  const sets = useFlashcardSets();
  const allCards = useFlashcards();

  const set = useMemo(
    () => (study ? sets.find((row) => row.id === study.setId) : undefined),
    [sets, study],
  );
  const pool = useMemo(
    () => (study && set ? studyCards(allCards, set.id, study.sectionId) : []),
    [allCards, set, study],
  );
  const poolKey = pool.map((card) => card.id).join("|");
  // The section order is part of the key: dragging a section heading restarts
  // an in-order deck in the new list order.
  const sectionKey = set?.sections.map((section) => section.id).join("|") ?? "";

  const [order, setOrder] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [leaving, setLeaving] = useState<{ card: Flashcard; flipped: boolean } | null>(null);
  const [answered, setAnswered] = useState<QuizOption | null>(null);
  const [answeredCard, setAnsweredCard] = useState<string | null>(null);
  const [correctCount, setCorrectCount] = useState(0);
  const [answeredCount, setAnsweredCount] = useState(0);
  const [done, setDone] = useState(false);
  const [seed, setSeed] = useState(0);
  const leaveTimer = useRef<number | null>(null);

  const deck =
    order.length > 0
      ? order
      : deckCards(pool, set?.sections ?? []).map((card) => card.id);
  const total = deck.length;
  const current = useMemo(() => {
    const id = deck[index];
    return (id ? pool.find((card) => card.id === id) : undefined) ?? null;
  }, [deck, index, pool]);

  /** One question per card, built from the whole scope as its wrong answers. */
  const question = useMemo<QuizQuestion | null>(() => {
    if (study?.mode !== "quiz" || !current) return null;
    return buildQuizQuestion(current, pool, study.direction);
    // poolKey restarts the question when cards join or leave the scope.
  }, [current, pool, poolKey, seed, study?.mode, study?.direction]);

  /** A new deck, section, side, order or restart starts a clean run. */
  useEffect(() => {
    if (!study) return;
    const ids = deckCards(pool, set?.sections ?? []).map((card) => card.id);
    setOrder(study.shuffle ? shuffle(ids) : ids);
    setIndex(0);
    setFlipped(false);
    setLeaving(null);
    setAnswered(null);
    setAnsweredCard(null);
    setCorrectCount(0);
    setAnsweredCount(0);
    setDone(false);
    if (leaveTimer.current != null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    // poolKey restarts only when cards join or leave the scope, not on edits.
  }, [
    study?.setId,
    study?.sectionId,
    study?.mode,
    study?.direction,
    study?.shuffle,
    seed,
    poolKey,
    sectionKey,
  ]);

  /** A new question starts unanswered; the old choice belongs to the last card. */
  useEffect(() => {
    setAnswered(null);
    setAnsweredCard(null);
  }, [current?.id, study?.mode, study?.direction, seed, poolKey]);

  useEffect(
    () => () => {
      if (leaveTimer.current != null) window.clearTimeout(leaveTimer.current);
    },
    [],
  );

  const isQuiz = study?.mode === "quiz";
  const quizReady = isQuizReady(pool, study?.direction ?? "question-first");
  const hasAnswered = answered != null && answeredCard === current?.id;

  const restart = () => setSeed((value) => value + 1);

  const changeMode = (mode: "flip" | "quiz") => {
    setStudyMode(mode);
    setSeed((value) => value + 1);
  };

  const flipDirection = () => {
    if (!study) return;
    setStudyDirection(
      study.direction === "question-first" ? "answer-first" : "question-first",
    );
  };

  const choose = (option: QuizOption) => {
    if (hasAnswered) return;
    setAnswered(option);
    setAnsweredCard(current?.id ?? null);
    setAnsweredCount((value) => value + 1);
    if (option.correct) setCorrectCount((value) => value + 1);
  };

  const next = () => {
    if (!isQuiz) {
      if (!current) return;
      if (index >= total - 1) {
        setDone(true);
        return;
      }
      setLeaving({ card: current, flipped });
      setFlipped(false);
      setIndex(index + 1);
      if (leaveTimer.current != null) window.clearTimeout(leaveTimer.current);
      leaveTimer.current = window.setTimeout(() => {
        setLeaving(null);
        leaveTimer.current = null;
      }, 320);
      return;
    }
    if (!hasAnswered) return;
    if (index >= total - 1) {
      setDone(true);
      return;
    }
    setIndex(index + 1);
  };

  const previous = () => {
    if (index === 0) return;
    setDone(false);
    setLeaving(null);
    setFlipped(false);
    setIndex(index - 1);
  };

  // Space flips when the page itself has focus; arrows move, 1–4 answer.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable='true']") != null);
      if (typing) return;

      if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft" && !isQuiz) {
        event.preventDefault();
        previous();
      } else if (
        event.key === " " &&
        !isQuiz &&
        target?.closest("button") == null
      ) {
        event.preventDefault();
        setFlipped((value) => !value);
      } else if (isQuiz && !hasAnswered && question && /^[1-4]$/.test(event.key)) {
        const option = question.options[Number(event.key) - 1];
        if (option) {
          event.preventDefault();
          choose(option);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!study) return null;

  const scopeName = study.sectionId
    ? set?.sections.find((section) => section.id === study.sectionId)?.name ?? "Section"
    : "All cards";
  const labels = sideLabels(study.direction);
  const step = done ? "Done" : `${Math.min(index + 1, total)} / ${total}`;
  const progress = done ? 100 : total === 0 ? 0 : (index / total) * 100;
  const showStep = !(isQuiz && !quizReady);

  return (
    <div
      className="fc-study"
      role="dialog"
      aria-modal="true"
      aria-label={`Study ${set?.title ?? "flashcards"}`}
    >
      <header className="fc-study-head">
        <button
          className="icon-btn"
          onClick={closeStudy}
          aria-label="Close study"
          title="Close (Esc)"
        >
          <X size={18} />
        </button>
        <div className="fc-study-titles">
          <span className="fc-study-title">{set?.title ?? "Flashcards"}</span>
          <span className="fc-study-sub">
            {isQuiz ? "Multiple choice" : "Flip through"} · {scopeName}
          </span>
        </div>
        {showStep && <span className="fc-study-step">{step}</span>}
      </header>

      <div className="fc-study-controls">
        <div className="seg" role="group" aria-label="Study mode">
          <button
            data-active={!isQuiz}
            aria-pressed={!isQuiz}
            onClick={() => changeMode("flip")}
          >
            <Layers size={11} /> Flip
          </button>
          <button
            data-active={isQuiz}
            aria-pressed={isQuiz}
            onClick={() => changeMode("quiz")}
          >
            <ListChecks size={11} /> Quiz
          </button>
        </div>

        <button
          className="btn sm fc-dir-btn"
          onClick={flipDirection}
          title={
            study.direction === "question-first"
              ? "Showing the question first · click to show the answer first"
              : "Showing the answer first · click to show the question first"
          }
        >
          <ArrowLeftRight size={12} />
          {study.direction === "question-first" ? "Question first" : "Answer first"}
        </button>

        {set && set.sections.length > 0 && (
          <Select
            value={study.sectionId ?? ""}
            ariaLabel="Section to study"
            className="fc-scope-select"
            options={[
              { value: "", label: "All cards" },
              ...set.sections.map((section) => ({
                value: section.id,
                label: section.name,
              })),
            ]}
            onChange={(value) => setStudySection(value || null)}
          />
        )}

        <div className="spacer" />
        {isQuiz && answeredCount > 0 && (
          <span className="fc-score">{correctCount} correct</span>
        )}
        <div
          className="fc-order"
          title="Shuffle the deck or keep the list and section order. Changing it starts the deck again."
        >
          <span>Shuffle</span>
          <Switch
            checked={study.shuffle}
            label="Shuffle the deck"
            onChange={setStudyShuffle}
          />
        </div>
        <button
          className="icon-btn"
          onClick={restart}
          title="Start again"
          aria-label="Start again"
        >
          <RotateCcw size={13} />
        </button>
      </div>

      <div className="fc-study-stage">
        {!set ? (
          <DonePanel
            icon={<Layers size={26} />}
            title="This set is no longer here"
            body="It was deleted, or it belongs to a workspace this device has left."
            onAgain={null}
            onClose={closeStudy}
          />
        ) : total === 0 ? (
          <DonePanel
            icon={<Layers size={26} />}
            title="No cards to study yet"
            body={
              study.sectionId
                ? "This section has no finished cards. Pick another section, or add cards in the set."
                : "A card needs both a question and an answer before it joins the deck."
            }
            onAgain={null}
            onClose={closeStudy}
          />
        ) : done ? (
          <DonePanel
            icon={isQuiz ? <Trophy size={26} /> : <Layers size={26} />}
            title={isQuiz ? "Quiz complete" : "Deck finished"}
            body={
              isQuiz
                ? `${correctCount} of ${answeredCount} correct · ${quizPercent(
                    correctCount,
                    answeredCount,
                  )}%`
                : `You went through all ${total} ${total === 1 ? "card" : "cards"}.`
            }
            onAgain={restart}
            onClose={closeStudy}
          />
        ) : isQuiz && !quizReady ? (
          <div className="fc-quiz">
            <div className="fc-quiz-blocked">
              <ListChecks size={20} />
              <strong>A quiz needs four different answers</strong>
              <p>
                This {study.sectionId ? "section" : "set"} does not have four
                cards with different answers yet. Add a few more cards, or flip
                through them instead.
              </p>
              <button className="btn sm primary" onClick={() => changeMode("flip")}>
                <Layers size={11} /> Flip instead
              </button>
            </div>
          </div>
        ) : isQuiz ? (
          <div className="fc-quiz">
            <div className="fc-quiz-card">
              <span className="fc-face-label">{labels.front}</span>
              <span className="fc-quiz-prompt">{question?.prompt ?? questionOf(current!, study.direction)}</span>
            </div>

            {question ? (
              <>
                <div className="fc-quiz-options" data-answered={answered ? "true" : undefined}>
                  {question.options.map((option, optionIndex) => {
                    const state = !hasAnswered
                      ? undefined
                      : option.correct
                        ? "correct"
                        : answered?.id === option.id
                          ? "wrong"
                          : "dim";
                    return (
                      <button
                        key={option.id}
                        className="fc-option"
                        data-state={state}
                        disabled={hasAnswered}
                        onClick={() => choose(option)}
                      >
                        <span className="fc-option-key">{optionIndex + 1}</span>
                        <span className="fc-option-label">{option.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div
                  className="fc-quiz-feedback"
                  role="status"
                  aria-live="polite"
                  data-tone={
                    hasAnswered ? (answered?.correct ? "good" : "bad") : undefined
                  }
                >
                  <span>
                    {hasAnswered
                      ? answered?.correct
                        ? "Correct."
                        : "Not quite. The right answer is highlighted."
                      : "Choose one answer."}
                  </span>
                  <div className="spacer" />
                  {hasAnswered && (
                    <button className="btn sm primary" onClick={next}>
                      {index >= total - 1 ? "See results" : "Next"} <ChevronRight size={11} />
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="fc-quiz-blocked">
                <strong>This deck cannot make a question</strong>
                <p>The cards in this section share too many answers. Try another section.</p>
              </div>
            )}
          </div>
        ) : (
          <div className="fc-deck-area">
            <div className="fc-deck">
              {deck
                .slice(index, index + 3)
                .map((id) => pool.find((card) => card.id === id))
                .filter((card): card is Flashcard => !!card)
                .map((card, depth) => (
                  <div
                    className="fc-slot"
                    key={card.id}
                    data-depth={depth}
                    data-top={depth === 0 ? "true" : undefined}
                    style={{ "--depth": depth } as CSSProperties}
                  >
                    <FlipCard
                      card={card}
                      direction={study.direction}
                      flipped={depth === 0 && flipped}
                      inactive={depth !== 0}
                      onFlip={() => {
                        if (depth === 0) setFlipped((value) => !value);
                      }}
                    />
                  </div>
                ))}
              {leaving && (
                <div className="fc-slot fc-file-out" data-depth={0} aria-hidden="true">
                  <FlipCard
                    card={leaving.card}
                    direction={study.direction}
                    flipped={leaving.flipped}
                    inactive
                    onFlip={() => undefined}
                  />
                </div>
              )}
            </div>

            <div className="fc-deck-controls">
              <button
                className="icon-btn"
                onClick={previous}
                disabled={index === 0}
                title="Previous card (←)"
                aria-label="Previous card"
              >
                <ChevronLeft size={17} />
              </button>
              <button className="btn fc-flip-btn" onClick={() => setFlipped((value) => !value)}>
                <RotateCcw size={13} /> Flip
              </button>
              <button
                className="icon-btn"
                onClick={next}
                title={index >= total - 1 ? "Finish" : "Next card (→)"}
                aria-label={index >= total - 1 ? "Finish" : "Next card"}
              >
                <ChevronRight size={17} />
              </button>
            </div>
            <span className="fc-deck-hint">
              Click the card or press Space to flip · ← → to move
            </span>
          </div>
        )}
      </div>

      <div className="fc-study-progress" aria-hidden="true">
        <span style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}

function FlipCard({
  card,
  direction,
  flipped,
  inactive,
  onFlip,
}: {
  card: Flashcard;
  direction: "question-first" | "answer-first";
  flipped: boolean;
  inactive?: boolean;
  onFlip: () => void;
}) {
  const labels = sideLabels(direction);
  return (
    <button
      type="button"
      className="fc-card"
      data-flipped={flipped ? "true" : undefined}
      disabled={inactive}
      aria-hidden={inactive ? true : undefined}
      tabIndex={inactive ? -1 : 0}
      aria-label={flipped ? `Show the ${labels.front.toLowerCase()}` : `Flip to the ${labels.back.toLowerCase()}`}
      onClick={onFlip}
    >
      <span className="fc-card-inner">
        <span className="fc-face">
          <span className="fc-face-label">{labels.front}</span>
          <span className="fc-face-text">{questionOf(card, direction)}</span>
          <span className="fc-face-hint">Tap to flip</span>
        </span>
        <span className="fc-face fc-face-back">
          <span className="fc-face-label">{labels.back}</span>
          <span className="fc-face-text">{answerOf(card, direction)}</span>
          <span className="fc-face-hint">Tap to flip back</span>
        </span>
      </span>
    </button>
  );
}

function DonePanel({
  icon,
  title,
  body,
  onAgain,
  onClose,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  onAgain: (() => void) | null;
  onClose: () => void;
}) {
  return (
    <div className="fc-done">
      <span className="fc-done-icon">{icon}</span>
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="fc-done-actions">
        {onAgain && (
          <button className="btn" onClick={onAgain}>
            <RotateCcw size={12} /> Study again
          </button>
        )}
        <button className="btn primary" onClick={onClose}>
          Back to set
        </button>
      </div>
    </div>
  );
}
