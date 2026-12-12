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
  SkipForward,
  Trophy,
  X,
} from "lucide-react";
import type { Flashcard } from "../../types";
import { useFlashcards, useFlashcardSets } from "../../db/hooks";
import {
  answerOf,
  buildQuizQuestion,
  canQuizFrom,
  deckCards,
  isQuizReady,
  moveItemToEnd,
  questionOf,
  quizChoicePool,
  quizPercent,
  shuffle,
  sideLabels,
  studyCards,
  type QuizChoiceSource,
  type QuizOption,
  type QuizQuestion,
} from "../../lib/flashcards";
import { useUI } from "../../store/ui";
import { MathText } from "../ui/MathText";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";

type QuizPhase = "setup" | "run" | "results";

const NOT_SURE_OPTION: QuizOption = {
  id: "not-sure",
  label: "I don't know",
  correct: false,
};

/**
 * A study session fills the window: a deck of stacked cards that flips and
 * files away, or a multiple-choice quiz. A quiz starts on a settings screen;
 * its run keeps the chosen scope and answer source.
 */
export function StudySession() {
  const study = useUI((s) => s.study);
  const closeStudy = useUI((s) => s.closeStudy);
  const setStudyMode = useUI((s) => s.setStudyMode);
  const setStudyDirection = useUI((s) => s.setStudyDirection);
  const setStudySection = useUI((s) => s.setStudySection);
  const setStudyShuffle = useUI((s) => s.setStudyShuffle);
  const setStudyQuizChoices = useUI((s) => s.setStudyQuizChoices);
  const askConfirm = useUI((s) => s.askConfirm);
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
  const setReady = useMemo(
    () => (set ? studyCards(allCards, set.id) : []),
    [allCards, set],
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
  const [quizPhase, setQuizPhase] = useState<QuizPhase>("setup");
  const [missedIds, setMissedIds] = useState<string[]>([]);
  const [seed, setSeed] = useState(0);
  const leaveTimer = useRef<number | null>(null);
  const promptRef = useRef<HTMLSpanElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  const deck =
    order.length > 0
      ? order
      : deckCards(pool, set?.sections ?? []).map((card) => card.id);
  const total = deck.length;
  const current = useMemo(() => {
    const id = deck[index];
    return (id ? pool.find((card) => card.id === id) : undefined) ?? null;
  }, [deck, index, pool]);

  const isQuiz = study?.mode === "quiz";
  const direction = study?.direction ?? "question-first";
  const quizChoices: QuizChoiceSource = study?.quizChoices ?? "set";
  const quizReady = isQuizReady(setReady, direction);
  const topicReady = canQuizFrom(pool, setReady, direction, "topic");
  const setupReady = canQuizFrom(pool, setReady, direction, quizChoices);

  /** One question per card, with wrong answers from the chosen source. */
  const question = useMemo<QuizQuestion | null>(() => {
    if (study?.mode !== "quiz" || quizPhase !== "run" || !current) return null;
    return buildQuizQuestion(
      current,
      quizChoicePool(current, setReady, quizChoices),
      direction,
    );
    // poolKey restarts the question when cards join or leave the scope.
  }, [
    current,
    setReady,
    poolKey,
    seed,
    study?.mode,
    direction,
    quizChoices,
    quizPhase,
  ]);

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
    setMissedIds([]);
    setDone(false);
    setQuizPhase("setup");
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
  }, [current?.id, study?.mode, study?.direction, seed, poolKey, quizPhase]);

  useEffect(
    () => () => {
      if (leaveTimer.current != null) window.clearTimeout(leaveTimer.current);
    },
    [],
  );

  const hasAnswered = answered != null && answeredCard === current?.id;

  /** Announce the new card, or move to Next once an answer is recorded. */
  useEffect(() => {
    if (!isQuiz || quizPhase !== "run") return;
    if (hasAnswered) {
      nextRef.current?.focus({ preventScroll: true });
    } else {
      promptRef.current?.focus({ preventScroll: true });
    }
  }, [current?.id, hasAnswered, isQuiz, quizPhase]);

  const resetRun = () => {
    setIndex(0);
    setFlipped(false);
    setLeaving(null);
    setAnswered(null);
    setAnsweredCard(null);
    setCorrectCount(0);
    setAnsweredCount(0);
    setDone(false);
    setMissedIds([]);
    if (leaveTimer.current != null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  };

  /** Start a quiz with every card in scope, or only the ids given. */
  const startQuiz = (onlyIds?: readonly string[]) => {
    if (!study) return;
    const ids =
      onlyIds && onlyIds.length > 0
        ? [...onlyIds]
        : deckCards(pool, set?.sections ?? []).map((card) => card.id);
    const next = onlyIds && onlyIds.length > 0 ? ids : study.shuffle ? shuffle(ids) : ids;
    setOrder(next);
    resetRun();
    setQuizPhase("run");
  };

  const changeMode = (mode: "flip" | "quiz") => {
    setStudyMode(mode);
    setQuizPhase("setup");
    setSeed((value) => value + 1);
  };

  const requestModeChange = (mode: "flip" | "quiz") => {
    if (mode === study?.mode) return;
    if (mode === "flip" && isQuiz && quizPhase === "run") {
      askConfirm({
        title: "Leave this quiz?",
        body: "Your score and answers will be lost. You can start the quiz again from the set.",
        confirmLabel: "Switch to flip",
        danger: true,
        focusCancel: true,
        onConfirm: () => changeMode("flip"),
      });
      return;
    }
    changeMode(mode);
  };

  const requestClose = () => {
    if (isQuiz && quizPhase === "run") {
      askConfirm({
        title: "Leave this quiz?",
        body: "Your score and answers will be lost. You can start a new quiz from the set.",
        confirmLabel: "Leave quiz",
        danger: true,
        focusCancel: true,
        onConfirm: closeStudy,
      });
      return;
    }
    closeStudy();
  };

  const restart = () => {
    if (!isQuiz) {
      setSeed((value) => value + 1);
      return;
    }
    if (quizPhase === "run") {
      askConfirm({
        title: "Restart this quiz?",
        body: "Your score and answers will be lost. The same quiz settings will be used.",
        confirmLabel: "Restart",
        danger: true,
        focusCancel: true,
        onConfirm: () => startQuiz(),
      });
      return;
    }
    startQuiz();
  };

  const flipDirection = () => {
    if (!study) return;
    setStudyDirection(
      study.direction === "question-first" ? "answer-first" : "question-first",
    );
  };

  const choose = (option: QuizOption) => {
    if (hasAnswered || !current) return;
    setAnswered(option);
    setAnsweredCard(current.id);
    setAnsweredCount((value) => value + 1);
    if (option.correct) {
      setCorrectCount((value) => value + 1);
    } else {
      setMissedIds((ids) => (ids.includes(current.id) ? ids : [...ids, current.id]));
    }
  };

  const markNotSure = () => choose(NOT_SURE_OPTION);

  /** Move the current card to the end of this round and show the next one. */
  const skip = () => {
    if (!isQuiz || hasAnswered || !current || index >= total - 1) return;
    setOrder(moveItemToEnd(deck, index));
    setAnswered(null);
    setAnsweredCard(null);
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
      setQuizPhase("results");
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
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing =
        !!target &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable='true']") != null);

      if (event.key === "Escape") {
        if (useUI.getState().confirm) return;
        event.preventDefault();
        requestClose();
        return;
      }
      if (typing) return;
      if (isQuiz && quizPhase !== "run") return;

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
  const labels = sideLabels(direction);
  const settingUp = isQuiz && quizPhase === "setup";
  const showingResults = isQuiz && quizPhase === "results";
  const step = showingResults || done ? "Done" : `${Math.min(index + 1, total)} / ${total}`;
  const progress = settingUp
    ? 0
    : showingResults || done
      ? 100
      : total === 0
        ? 0
        : (index / total) * 100;
  const showStep = !settingUp && !(isQuiz && !quizReady);
  const scopeLabel = `${pool.length} ${pool.length === 1 ? "question" : "questions"}`;
  const sourceLabel =
    quizChoices === "set" ? "choices from the whole set" : "choices from each topic";
  const correctAnswer = question?.options.find((option) => option.correct)?.label;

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
          onClick={requestClose}
          aria-label="Close study"
          title="Close (Esc)"
        >
          <X size={18} />
        </button>
        <div className="fc-study-titles">
          <span className="fc-study-title">{set?.title ?? "Flashcards"}</span>
          <span className="fc-study-sub">
            {isQuiz
              ? settingUp
                ? "Quiz setup"
                : showingResults
                  ? "Quiz results"
                  : "Multiple choice"
              : "Flip through"}{" "}
            · {scopeName}
          </span>
        </div>
        {showStep && <span className="fc-study-step">{step}</span>}
      </header>

      {!settingUp && !showingResults && (
        <div className="fc-study-controls">
          <div className="seg" role="group" aria-label="Study mode">
            <button
              data-active={!isQuiz}
              aria-pressed={!isQuiz}
              onClick={() => requestModeChange("flip")}
            >
              <Layers size={11} /> Flip
            </button>
            <button
              data-active={isQuiz}
              aria-pressed={isQuiz}
              onClick={() => requestModeChange("quiz")}
            >
              <ListChecks size={11} /> Quiz
            </button>
          </div>

          {isQuiz ? (
            <>
              <span className="fc-quiz-run-label">{scopeName}</span>
              <div className="spacer" />
              {answeredCount > 0 && (
                <span className="fc-score">{correctCount} correct</span>
              )}
              <button
                className="icon-btn"
                onClick={restart}
                title="Start this quiz again"
                aria-label="Start this quiz again"
              >
                <RotateCcw size={13} />
              </button>
            </>
          ) : (
            <>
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
            </>
          )}
        </div>
      )}

      <div className="fc-study-stage">
        {!set ? (
          <DonePanel
            icon={<Layers size={26} />}
            title="This set is no longer here"
            body="It was deleted, or it belongs to a workspace this device has left."
            onAgain={null}
            onClose={requestClose}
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
            onClose={requestClose}
          />
        ) : settingUp ? (
          <div className="fc-quiz-setup">
            <div className="fc-quiz-setup-head">
              <span className="fc-quiz-setup-mark" aria-hidden>
                <ListChecks size={20} />
              </span>
              <div>
                <h2>Set up your quiz</h2>
                <p>
                  Choose how the questions work. You can retry the terms you miss
                  when the quiz ends.
                </p>
              </div>
            </div>

            <div className="fc-quiz-settings">
              <div className="fc-quiz-setting">
                <span className="fc-quiz-setting-label">Cards</span>
                <div className="fc-quiz-setting-control">
                  {set.sections.length > 0 ? (
                    <select
                      className="input fc-quiz-scope"
                      value={study.sectionId ?? ""}
                      aria-label="Cards to include in the quiz"
                      onChange={(event) => setStudySection(event.target.value || null)}
                    >
                      <option value="">All {setReady.length} cards</option>
                      {set.sections.map((section) => (
                        <option key={section.id} value={section.id}>
                          {section.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="fc-quiz-value">All {setReady.length} cards</span>
                  )}
                </div>
              </div>

              <div className="fc-quiz-setting">
                <span className="fc-quiz-setting-label">Show first</span>
                <div className="seg fc-quiz-seg" role="group" aria-label="Quiz prompt side">
                  <button
                    type="button"
                    data-active={direction === "question-first"}
                    aria-pressed={direction === "question-first"}
                    onClick={() => setStudyDirection("question-first")}
                  >
                    Question
                  </button>
                  <button
                    type="button"
                    data-active={direction === "answer-first"}
                    aria-pressed={direction === "answer-first"}
                    onClick={() => setStudyDirection("answer-first")}
                  >
                    Answer
                  </button>
                </div>
              </div>

              <div className="fc-quiz-setting">
                <span className="fc-quiz-setting-label">Order</span>
                <div className="seg fc-quiz-seg" role="group" aria-label="Quiz card order">
                  <button
                    type="button"
                    data-active={!study.shuffle}
                    aria-pressed={!study.shuffle}
                    onClick={() => setStudyShuffle(false)}
                  >
                    In order
                  </button>
                  <button
                    type="button"
                    data-active={study.shuffle}
                    aria-pressed={study.shuffle}
                    onClick={() => setStudyShuffle(true)}
                  >
                    Shuffle
                  </button>
                </div>
              </div>

              <div className="fc-quiz-setting fc-quiz-setting-wide">
                <span className="fc-quiz-setting-label">Answer choices</span>
                <div
                  className="fc-quiz-source"
                  role="group"
                  aria-label="Where wrong answer choices come from"
                >
                  <button
                    type="button"
                    className="fc-quiz-source-btn"
                    data-active={quizChoices === "set"}
                    aria-pressed={quizChoices === "set"}
                    onClick={() => setStudyQuizChoices("set")}
                  >
                    <span className="fc-quiz-source-title">Whole set</span>
                    <span className="fc-quiz-source-hint">
                      Wrong answers can come from any card in this set.
                    </span>
                  </button>
                  <button
                    type="button"
                    className="fc-quiz-source-btn"
                    data-active={quizChoices === "topic"}
                    aria-pressed={quizChoices === "topic"}
                    disabled={!topicReady && quizChoices !== "topic"}
                    title={
                      topicReady
                        ? "Wrong answers come only from the same section."
                        : "One or more topics do not have four different answers."
                    }
                    onClick={() => setStudyQuizChoices("topic")}
                  >
                    <span className="fc-quiz-source-title">Same topic</span>
                    <span className="fc-quiz-source-hint">
                      Wrong answers come only from the same section.
                    </span>
                  </button>
                </div>
                {!topicReady && setupReady && (
                  <p className="fc-quiz-note">
                    Same-topic choices need four different answers in every
                    section. Choose the whole set, or quiz one larger section.
                  </p>
                )}
              </div>
            </div>

            {!setupReady && quizChoices === "set" && (
              <p className="fc-quiz-note fc-quiz-setup-warning">
                This setup needs four different answers. Choose another side or
                section, add cards, or use same-topic choices where they work.
              </p>
            )}

            <div className="fc-quiz-setup-foot">
              <span className="fc-quiz-summary">
                {scopeLabel} · {direction === "question-first" ? "question first" : "answer first"} ·{" "}
                {study.shuffle ? "shuffled" : "in order"} · {sourceLabel}
              </span>
              <button
                className="btn primary"
                onClick={() => startQuiz()}
                disabled={!setupReady}
                autoFocus
              >
                Start quiz <ChevronRight size={12} />
              </button>
            </div>
          </div>
        ) : showingResults ? (
          <DonePanel
            icon={<Trophy size={26} />}
            title="Quiz complete"
            body={`${correctCount} of ${answeredCount} correct · ${quizPercent(
              correctCount,
              answeredCount,
            )}%${
              missedIds.length > 0
                ? ` · ${missedIds.length} ${
                    missedIds.length === 1 ? "term" : "terms"
                  } missed`
                : " · a perfect round"
            }`}
            onAgain={() => startQuiz()}
            onRetryMissed={missedIds.length > 0 ? () => startQuiz(missedIds) : null}
            missedCount={missedIds.length}
            onClose={requestClose}
          />
        ) : isQuiz && !quizReady ? (
          <div className="fc-quiz">
            <div className="fc-quiz-blocked">
              <ListChecks size={20} />
              <strong>A quiz needs four different answers</strong>
              <p>
                This {study.sectionId ? "section" : "set"} does not have four
                different answers yet. Add a few more cards, or flip through
                them instead.
              </p>
              <button className="btn sm primary" onClick={() => changeMode("flip")}>
                <Layers size={11} /> Flip instead
              </button>
            </div>
          </div>
        ) : done ? (
          <DonePanel
            icon={<Layers size={26} />}
            title="Deck finished"
            body={`You went through all ${total} ${total === 1 ? "card" : "cards"}.`}
            onAgain={() => setSeed((value) => value + 1)}
            onClose={requestClose}
          />
        ) : isQuiz ? (
          <div className="fc-quiz">
            <div className="fc-quiz-card">
              <span className="fc-face-label">{labels.front}</span>
              <span className="fc-quiz-prompt" ref={promptRef} tabIndex={-1}>
                <MathText
                  text={question?.prompt ?? (current ? questionOf(current, direction) : "")}
                />
              </span>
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
                        <span className="fc-option-label">
                          <MathText text={option.label} />
                        </span>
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
                    {!hasAnswered ? (
                      index >= total - 1
                        ? "This is the last card. Answer it or say you don't know to finish."
                        : "Choose one answer, skip it, or say you don't know."
                    ) : answered?.correct ? (
                      "Correct."
                    ) : answered?.id === NOT_SURE_OPTION.id ? (
                      <>
                        Not sure. The answer is “
                        <MathText text={correctAnswer ?? "highlighted above"} />”.
                      </>
                    ) : (
                      "Not quite. The right answer is highlighted."
                    )}
                  </span>
                  <div className="spacer" />
                  {hasAnswered ? (
                    <button ref={nextRef} className="btn sm primary" onClick={next}>
                      {index >= total - 1 ? "See results" : "Next"} <ChevronRight size={11} />
                    </button>
                  ) : (
                    <div className="fc-quiz-actions">
                      <button
                        className="btn sm"
                        onClick={skip}
                        disabled={index >= total - 1}
                        title={
                          index >= total - 1
                            ? "This is the last card. Answer it or say you don't know to finish."
                            : "Move this card to the end of the quiz"
                        }
                      >
                        <SkipForward size={11} /> Skip
                      </button>
                      <button
                        className="btn sm"
                        onClick={markNotSure}
                        title="Mark this card wrong and show the answer"
                      >
                        I don't know
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="fc-quiz-blocked">
                <strong>This deck cannot make a question</strong>
                <p>
                  The cards in this topic share too many answers. Try the whole set,
                  or another section.
                </p>
                <button className="btn sm" onClick={() => setQuizPhase("setup")}>
                  Change quiz settings
                </button>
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
                      direction={direction}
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
                    direction={direction}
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
          <span className="fc-face-text">
            <MathText text={questionOf(card, direction)} />
          </span>
          <span className="fc-face-hint">Tap to flip</span>
        </span>
        <span className="fc-face fc-face-back">
          <span className="fc-face-label">{labels.back}</span>
          <span className="fc-face-text">
            <MathText text={answerOf(card, direction)} />
          </span>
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
  onRetryMissed,
  missedCount = 0,
  onClose,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  onAgain: (() => void) | null;
  onRetryMissed?: (() => void) | null;
  missedCount?: number;
  onClose: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <div className="fc-done">
      <span className="fc-done-icon">{icon}</span>
      <h2 ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      <p>{body}</p>
      <div className="fc-done-actions">
        {onRetryMissed && missedCount > 0 && (
          <button className="btn primary" onClick={onRetryMissed}>
            <RotateCcw size={12} /> Retry {missedCount} missed
          </button>
        )}
        {onAgain && (
          <button className={`btn${onRetryMissed ? "" : " primary"}`} onClick={onAgain}>
            <RotateCcw size={12} /> {onRetryMissed ? "Study all again" : "Study again"}
          </button>
        )}
        <button className={`btn${onAgain || onRetryMissed ? "" : " primary"}`} onClick={onClose}>
          Back to set
        </button>
      </div>
    </div>
  );
}
