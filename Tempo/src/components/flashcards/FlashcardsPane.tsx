import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  GripVertical,
  Layers,
  ListChecks,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { format } from "date-fns";
import type { Flashcard, FlashcardSet } from "../../types";
import { PALETTE } from "../../types";
import {
  addFlashcardSection,
  createFlashcard,
  createFlashcardSet,
  deleteEmptyFlashcards,
  deleteFlashcard,
  deleteFlashcardSet,
  removeFlashcardSection,
  renameFlashcardSection,
  reorderFlashcards,
  reorderFlashcardSections,
  updateFlashcard,
  updateFlashcardSet,
} from "../../db/db";
import { useFlashcards, useFlashcardSets } from "../../db/hooks";
import {
  isQuizReady,
  moveCardPlacements,
  moveSectionOrder,
  studyCards,
} from "../../lib/flashcards";
import { MathText } from "../ui/MathText";
import { useUI } from "../../store/ui";

/**
 * Flashcards are their own view: an index of decks, a deck shown as the same
 * two columns it is written in, and an inline editor opened from the pencil.
 * The study session itself lives at the app level, so the deck fills the
 * window instead of being clipped by a pane.
 */
export function FlashcardsPane() {
  const sets = useFlashcardSets();
  const cards = useFlashcards();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");

  // A missing id simply shows the index: a set can vanish under a sync pull,
  // and a brand-new set is in the state one live-query tick before it is here.
  const selected = sets.find((set) => set.id === selectedId) ?? null;

  const countFor = (setId: string) =>
    cards.filter((card) => card.setId === setId && (card.term.trim() || card.definition.trim()))
      .length;

  const totalCards = sets.reduce((sum, set) => sum + countFor(set.id), 0);

  const addSet = async () => {
    const title = newTitle.trim();
    if (!title) {
      setCreating(false);
      return;
    }
    const set = await createFlashcardSet({ title });
    setNewTitle("");
    setCreating(false);
    setSelectedId(set.id);
    setEditing(true);
  };

  if (selected) {
    return editing ? (
      <SetEditor
        key={selected.id}
        set={selected}
        cards={cards.filter((card) => card.setId === selected.id)}
        onDone={() => setEditing(false)}
        onDeleted={() => {
          setEditing(false);
          setSelectedId(null);
        }}
      />
    ) : (
      <SetDetail
        key={selected.id}
        set={selected}
        cards={cards.filter((card) => card.setId === selected.id)}
        onBack={() => setSelectedId(null)}
        onEdit={() => setEditing(true)}
      />
    );
  }

  return (
    <div className="flashcards">
      <div className="fc-toolbar">
        <div className="fc-headline">
          <Layers size={13} />
          <span>
            {sets.length} {sets.length === 1 ? "set" : "sets"} · {totalCards}{" "}
            {totalCards === 1 ? "card" : "cards"}
          </span>
        </div>
        <button
          className="btn sm"
          onClick={() => setCreating((value) => !value)}
          title="Create a flashcard set"
        >
          <Plus size={12} /> New set
        </button>
      </div>

      {creating && (
        <div className="fc-create">
          <input
            className="input"
            autoFocus
            value={newTitle}
            placeholder="Set name, e.g. Biology terms"
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void addSet();
              if (event.key === "Escape") {
                setCreating(false);
                setNewTitle("");
              }
            }}
            onBlur={() => {
              if (!newTitle.trim()) setCreating(false);
            }}
          />
          <button className="btn sm primary" onClick={() => void addSet()} disabled={!newTitle.trim()}>
            Create
          </button>
        </div>
      )}

      {sets.length === 0 ? (
        <div className="empty fc-empty">
          <strong>No flashcard sets yet</strong>
          A set holds the questions and answers for one subject. Add sections to
          divide it, then flip through the deck or take a quiz.
        </div>
      ) : (
        <div className="fc-set-grid">
          {sets.map((set) => {
            const count = countFor(set.id);
            const sections = set.sections.length;
            return (
              <button
                key={set.id}
                className="fc-set-card"
                onClick={() => {
                  setSelectedId(set.id);
                  setEditing(false);
                }}
                title={`Open ${set.title}`}
              >
                <span className="fc-set-rail" style={{ background: set.color }} />
                <span className="fc-set-body">
                  <span className="fc-set-title">{set.title}</span>
                  <span className="fc-set-meta">
                    {count} {count === 1 ? "card" : "cards"}
                    {sections > 0 &&
                      ` · ${sections} ${sections === 1 ? "section" : "sections"}`}
                  </span>
                  <span className="fc-set-foot">Edited {format(set.updatedAt, "MMM d")}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The sections in display order, with cards outside every section last. */
function groupsOf(set: FlashcardSet, cards: Flashcard[], keepEmpty: boolean) {
  const known = new Set(set.sections.map((section) => section.id));
  const bySection = new Map<string, Flashcard[]>();
  const unsectioned: Flashcard[] = [];
  const ordered = [...cards].sort(
    (a, b) => a.order - b.order || a.createdAt - b.createdAt,
  );
  for (const card of ordered) {
    if (card.sectionId && known.has(card.sectionId)) {
      const list = bySection.get(card.sectionId) ?? [];
      list.push(card);
      bySection.set(card.sectionId, list);
    } else {
      unsectioned.push(card);
    }
  }
  const groups: { id: string | null; name: string | null; cards: Flashcard[] }[] =
    set.sections.map((section) => ({
      id: section.id,
      name: section.name,
      cards: bySection.get(section.id) ?? [],
    }));
  groups.push({ id: null, name: null, cards: unsectioned });
  return keepEmpty ? groups : groups.filter((group) => group.cards.length > 0);
}

function SetDetail({
  set,
  cards,
  onBack,
  onEdit,
}: {
  set: FlashcardSet;
  cards: Flashcard[];
  onBack: () => void;
  onEdit: () => void;
}) {
  const openStudy = useUI((s) => s.openStudy);
  const groups = useMemo(() => groupsOf(set, cards, false), [set, cards]);
  const ready = useMemo(() => studyCards(cards, set.id), [cards, set.id]);
  const quizReady = isQuizReady(ready);
  const sections = set.sections.length;

  return (
    <div className="flashcards fc-detail">
      <div className="fc-detail-head">
        <button className="icon-btn" onClick={onBack} title="All sets" aria-label="All sets">
          <ChevronLeft size={16} />
        </button>
        <span className="project-dot" style={{ background: set.color }} />
        <div className="fc-detail-titles">
          <span className="fc-detail-title">{set.title}</span>
          <span className="fc-detail-meta">
            {ready.length} {ready.length === 1 ? "card" : "cards"}
            {sections > 0 &&
              ` · ${sections} ${sections === 1 ? "section" : "sections"}`}
          </span>
        </div>
        <div className="spacer" />
        <button className="btn sm" onClick={onEdit} title="Edit this set">
          <Pencil size={12} /> Edit
        </button>
        <button
          className="btn sm"
          onClick={() => openStudy(set.id, "flip")}
          disabled={ready.length === 0}
          title="Flip through the deck"
        >
          <Layers size={12} /> Flip
        </button>
        <button
          className="btn sm primary"
          onClick={() => openStudy(set.id, "quiz")}
          disabled={!quizReady}
          title={
            quizReady
              ? "Take a multiple-choice quiz"
              : "A quiz needs four different answers"
          }
        >
          <ListChecks size={12} /> Quiz
        </button>
      </div>

      {ready.length > 0 && !quizReady && (
        <div className="fc-hint-line">
          A quiz needs four different answers. Flip through this set instead,
          or add more cards.
        </div>
      )}

      {groups.length === 0 || ready.length === 0 ? (
        <div className="empty fc-empty">
          <strong>{cards.length === 0 ? "This set is empty" : "No finished cards yet"}</strong>
          {cards.length === 0
            ? "Use Edit to write the first question and answer."
            : "A card needs both sides before you can study it."}
          <button className="btn sm primary fc-empty-btn" onClick={onEdit}>
            <Pencil size={12} /> Add cards
          </button>
        </div>
      ) : (
        <div className="fc-table">
          <div className="fc-table-head" aria-hidden>
            <span>Question or word</span>
            <span>Answer or definition</span>
          </div>
          {groups.map((group) => (
            <div className="fc-group" key={group.id ?? "unsectioned"}>
              {(group.name || sections > 0) && (
                <div className="fc-group-head">
                  <span>{group.name ?? "No section"}</span>
                  <span className="fc-group-count">{group.cards.length}</span>
                </div>
              )}
              {group.cards.map((card) => (
                <div className="fc-row" key={card.id}>
                  <span className="fc-term">
                    <MathText text={card.term.trim() || "—"} />
                  </span>
                  <span className="fc-definition">
                    <MathText text={card.definition.trim() || "—"} />
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type DropTarget = {
  groupId: string | null;
  beforeId: string | null;
  rowId: string | null;
  edge: "before" | "after" | "end";
};

type SectionDropTarget = {
  sectionId: string | null;
  edge: "before" | "after";
};

type TouchDrag = {
  kind: "card" | "section";
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  frame: number | null;
  speed: number;
};

function sameCardDrop(a: DropTarget | null, b: DropTarget | null): boolean {
  return (
    a?.groupId === b?.groupId &&
    a?.beforeId === b?.beforeId &&
    a?.rowId === b?.rowId &&
    a?.edge === b?.edge
  );
}

function sameSectionDrop(
  a: SectionDropTarget | null,
  b: SectionDropTarget | null,
): boolean {
  return a?.sectionId === b?.sectionId && a?.edge === b?.edge;
}

function SetEditor({
  set,
  cards,
  onDone,
  onDeleted,
}: {
  set: FlashcardSet;
  cards: Flashcard[];
  onDone: () => void;
  onDeleted: () => void;
}) {
  const toast = useUI((s) => s.toast);
  const askConfirm = useUI((s) => s.askConfirm);
  const openStudy = useUI((s) => s.openStudy);
  const [title, setTitle] = useState(set.title);
  const [drafts, setDrafts] = useState<
    Record<string, { term?: string; definition?: string }>
  >({});
  const [focusId, setFocusId] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [sectionName, setSectionName] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [sectionDragId, setSectionDragId] = useState<string | null>(null);
  const [sectionDrop, setSectionDrop] = useState<SectionDropTarget | null>(null);
  const dragRef = useRef<string | null>(null);
  const dropRef = useRef<DropTarget | null>(null);
  const sectionDragRef = useRef<string | null>(null);
  const sectionDropRef = useRef<SectionDropTarget | null>(null);
  const touchDrag = useRef<TouchDrag | null>(null);
  const sectionsRef = useRef(set.sections);
  const cardSaveRef = useRef<Promise<void>>(Promise.resolve());
  const sectionSaveRef = useRef<Promise<void>>(Promise.resolve());
  const groups = useMemo(() => groupsOf(set, cards, true), [set, cards]);

  useEffect(() => {
    sectionsRef.current = set.sections;
  }, [set.sections]);

  useEffect(
    () => () => {
      const drag = touchDrag.current;
      if (drag?.frame != null) cancelAnimationFrame(drag.frame);
    },
    [],
  );
  // The Study button must see text that is still in the inputs, not only the
  // last saved row. A card counts as ready when both sides have text.
  const readyDrafts = useMemo(
    () =>
      cards.filter((card) => {
        const term = (drafts[card.id]?.term ?? card.term).trim();
        const definition = (drafts[card.id]?.definition ?? card.definition).trim();
        return Boolean(term && definition);
      }).length,
    [cards, drafts],
  );

  const fieldValue = (card: Flashcard, field: "term" | "definition") =>
    drafts[card.id]?.[field] ?? card[field];

  const setField = (card: Flashcard, field: "term" | "definition", value: string) =>
    setDrafts((current) => ({
      ...current,
      [card.id]: { ...current[card.id], [field]: value },
    }));

  const saveCard = (card: Flashcard) => {
    const draft = drafts[card.id];
    if (!draft) return;
    const term = draft.term ?? card.term;
    const definition = draft.definition ?? card.definition;
    if (term === card.term && definition === card.definition) return;
    void updateFlashcard(card.id, { term, definition });
  };

  const saveTitle = () => {
    const clean = title.trim();
    if (!clean) {
      setTitle(set.title);
      return;
    }
    if (clean !== set.title) void updateFlashcardSet(set.id, { title: clean });
    if (clean !== title) setTitle(clean);
  };

  /** Leave the editor: write every pending side and order, then go. */
  const finish = async () => {
    const clean = title.trim() || set.title;
    if (clean !== set.title) await updateFlashcardSet(set.id, { title: clean });
    for (const card of cards) {
      const draft = drafts[card.id];
      if (!draft) continue;
      const term = draft.term ?? card.term;
      const definition = draft.definition ?? card.definition;
      if (term !== card.term || definition !== card.definition) {
        await updateFlashcard(card.id, { term, definition });
      }
    }
    await deleteEmptyFlashcards(set.id);
    await Promise.all([cardSaveRef.current, sectionSaveRef.current]);
    onDone();
  };

  const addCard = async (sectionId: string | null) => {
    const card = await createFlashcard({ setId: set.id, sectionId });
    setFocusId(card.id);
  };

  const addSection = async () => {
    const name = sectionName.trim();
    if (!name) {
      setAddingSection(false);
      return;
    }
    await addFlashcardSection(set.id, name);
    setSectionName("");
    setAddingSection(false);
  };

  const setDropTarget = (next: DropTarget | null) => {
    if (sameCardDrop(dropRef.current, next)) return;
    dropRef.current = next;
    setDrop(next);
  };

  const setSectionDropTarget = (next: SectionDropTarget | null) => {
    if (sameSectionDrop(sectionDropRef.current, next)) return;
    sectionDropRef.current = next;
    setSectionDrop(next);
  };

  const endDrag = () => {
    dragRef.current = null;
    setDragId(null);
    setDropTarget(null);
  };

  const endSectionDrag = () => {
    sectionDragRef.current = null;
    setSectionDragId(null);
    setSectionDropTarget(null);
  };

  const commitMove = (cardId: string, target: DropTarget) => {
    const placements = moveCardPlacements(groups, cardId, target.groupId, target.beforeId);
    if (placements.length === 0) return;
    cardSaveRef.current = cardSaveRef.current
      .then(() => reorderFlashcards(set.id, placements))
      .catch(() => {
        toast("Could not save the card order", { tone: "error" });
      });
  };

  /** Save a section order without dropping a fast second move. */
  const queueSectionOrder = (next: FlashcardSet["sections"]) => {
    sectionsRef.current = next;
    const ids = next.map((section) => section.id);
    sectionSaveRef.current = sectionSaveRef.current
      .then(() => reorderFlashcardSections(set.id, ids))
      .catch(() => {
        toast("Could not save the section order", { tone: "error" });
      });
  };

  /** Turn a section drop into the section that should follow it. */
  const commitSectionMove = (sectionId: string, target: SectionDropTarget) => {
    const sections = sectionsRef.current;
    const rest = sections.filter((section) => section.id !== sectionId);
    let beforeId: string | null = null;
    if (target.sectionId != null) {
      const index = rest.findIndex((section) => section.id === target.sectionId);
      if (index < 0) return;
      beforeId =
        target.edge === "before" ? target.sectionId : (rest[index + 1]?.id ?? null);
    }
    const next = moveSectionOrder(sections, sectionId, beforeId);
    if (next) queueSectionOrder(next);
  };

  /** Keyboard path for the section grip: one step up or down. */
  const moveSectionStep = (sectionId: string, delta: -1 | 1) => {
    const sections = sectionsRef.current;
    const index = sections.findIndex((section) => section.id === sectionId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= sections.length) return;
    const beforeId =
      delta < 0
        ? (sections[targetIndex]?.id ?? null)
        : (sections[targetIndex + 1]?.id ?? null);
    const next = moveSectionOrder(sections, sectionId, beforeId);
    if (next) queueSectionOrder(next);
  };

  /** One step up or down, across a section edge when the card is at the edge. */
  const moveCardStep = (
    group: { id: string | null; name: string | null; cards: Flashcard[] },
    groupIndex: number,
    card: Flashcard,
    position: number,
    delta: -1 | 1,
  ) => {
    const atStart = position === 0;
    const atEnd = position === group.cards.length - 1;
    let target = group;
    let beforeId: string | null = null;
    if (delta < 0) {
      if (!atStart) {
        beforeId = group.cards[position - 1]?.id ?? null;
      } else if (groupIndex > 0) {
        target = groups[groupIndex - 1];
      } else {
        return;
      }
    } else if (!atEnd) {
      beforeId = group.cards[position + 2]?.id ?? null;
    } else if (groupIndex < groups.length - 1) {
      target = groups[groupIndex + 1];
      beforeId = target.cards[0]?.id ?? null;
    } else {
      return;
    }
    const placements = moveCardPlacements(groups, card.id, target.id, beforeId);
    if (placements.length > 0) void reorderFlashcards(set.id, placements);
  };

  /** The section and gap under a pointer, for native and touch dragging. */
  const targetFor = (element: HTMLElement | null, clientY: number): DropTarget | null => {
    const groupEl = element?.closest<HTMLElement>("[data-fc-group]");
    if (!groupEl) return null;
    const group = groups.find((row) => (row.id ?? "") === (groupEl.dataset.fcGroup ?? ""));
    if (!group) return null;
    const rowEl = element?.closest<HTMLElement>("[data-fc-card]");
    const rowId = rowEl?.dataset.fcCard ?? null;
    if (!rowEl || !rowId) {
      return { groupId: group.id, beforeId: null, rowId: null, edge: "end" };
    }
    const index = group.cards.findIndex((card) => card.id === rowId);
    if (index < 0) return null;
    const rect = rowEl.getBoundingClientRect();
    const after = clientY > rect.top + rect.height / 2;
    return {
      groupId: group.id,
      beforeId: after ? (group.cards[index + 1]?.id ?? null) : rowId,
      rowId,
      edge: after ? "after" : "before",
    };
  };

  /** The section heading under a pointer, for native and touch dragging. */
  const sectionTargetFor = (
    element: HTMLElement | null,
    clientY: number,
  ): SectionDropTarget | null => {
    const groupEl = element?.closest<HTMLElement>("[data-fc-group]");
    if (!groupEl) return null;
    const sectionId = groupEl.dataset.fcGroup || null;
    if (sectionId === sectionDragRef.current) return null;
    // The unsectioned group stays last, so it marks the end of the real sections.
    if (sectionId == null) return { sectionId: null, edge: "before" };
    const head = groupEl.querySelector<HTMLElement>(".fc-edit-group-head") ?? groupEl;
    const rect = head.getBoundingClientRect();
    return {
      sectionId,
      edge: clientY > rect.top + rect.height / 2 ? "after" : "before",
    };
  };

  const startSectionDrag = (
    event: DragEvent<HTMLButtonElement>,
    sectionId: string,
  ) => {
    if (touchDrag.current) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", sectionId);
    const head = event.currentTarget.closest<HTMLElement>(".fc-edit-group-head");
    if (head) event.dataTransfer.setDragImage(head, 24, 12);
    sectionDragRef.current = sectionId;
    setSectionDragId(sectionId);
    setSectionDropTarget(null);
  };

  const onGroupDragOver = (event: DragEvent<HTMLElement>) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (sectionDragRef.current) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setSectionDropTarget(sectionTargetFor(target, event.clientY));
      return;
    }
    if (!dragRef.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(targetFor(target, event.clientY));
  };

  /**
   * A finger drag uses pointer events because native HTML5 drag does not fire
   * on touch screens. One grip captures the pointer, so a finger can cross a
   * section edge without scrolling. Near an edge, the editor scrolls itself.
   */
  const updateTouchTarget = (current: TouchDrag) => {
    const element = document.elementFromPoint(current.lastX, current.lastY);
    const target = element instanceof HTMLElement ? element : null;
    if (current.kind === "card") {
      setDropTarget(targetFor(target, current.lastY));
    } else {
      setSectionDropTarget(sectionTargetFor(target, current.lastY));
    }
  };

  const stopTouchScroll = (current: TouchDrag) => {
    current.speed = 0;
    if (current.frame != null) {
      cancelAnimationFrame(current.frame);
      current.frame = null;
    }
  };

  const updateTouchScroll = (current: TouchDrag) => {
    const scroller = document.querySelector<HTMLElement>(".fc-editor");
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const edge = 64;
    const speed =
      current.lastY < rect.top + edge
        ? -8
        : current.lastY > rect.bottom - edge
          ? 8
          : 0;
    current.speed = speed;
    if (speed === 0) {
      stopTouchScroll(current);
      return;
    }
    // The first move scrolls at once and starts the frame loop. Later moves
    // only change the speed; they do not add a second step on top of a frame.
    if (current.frame != null) return;
    const before = scroller.scrollTop;
    scroller.scrollTop += speed;
    if (scroller.scrollTop !== before) updateTouchTarget(current);
    const tick = () => {
      const active = touchDrag.current;
      if (!active || active !== current || active.frame == null) return;
      if (active.speed === 0) {
        active.frame = null;
        return;
      }
      const before = scroller.scrollTop;
      scroller.scrollTop += active.speed;
      if (scroller.scrollTop === before) {
        active.frame = null;
        return;
      }
      updateTouchTarget(active);
      active.frame = requestAnimationFrame(tick);
    };
    current.frame = requestAnimationFrame(tick);
  };

  const startTouchDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: TouchDrag["kind"],
    id: string,
  ) => {
    if (event.pointerType === "mouse" || event.button !== 0) return;
    // One finger owns the drag; a second touch should not move anything.
    if (touchDrag.current) return;
    touchDrag.current = {
      kind,
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
      frame: null,
      speed: 0,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Without capture, a finger that leaves the grip would never send
      // pointerup. Do not leave a half-open gesture behind.
      touchDrag.current = null;
      return;
    }
  };

  const moveTouchDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = touchDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.lastX = event.clientX;
    current.lastY = event.clientY;
    if (!current.active) {
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (dx * dx + dy * dy < 36) return;
      current.active = true;
      if (current.kind === "card") {
        dragRef.current = current.id;
        setDragId(current.id);
        setDropTarget(null);
      } else {
        sectionDragRef.current = current.id;
        setSectionDragId(current.id);
        setSectionDropTarget(null);
      }
    }
    event.preventDefault();
    updateTouchTarget(current);
    updateTouchScroll(current);
  };

  const endTouchDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = touchDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    stopTouchScroll(current);
    touchDrag.current = null;
    if (!current.active) return;
    if (current.kind === "card") {
      const target = dropRef.current;
      endDrag();
      if (target) commitMove(current.id, target);
    } else {
      const target = sectionDropRef.current;
      endSectionDrag();
      if (target) commitSectionMove(current.id, target);
    }
  };

  const cancelTouchDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = touchDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    stopTouchScroll(current);
    touchDrag.current = null;
    if (!current.active) return;
    if (current.kind === "card") endDrag();
    else endSectionDrag();
  };

  const onGroupDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (sectionDragRef.current) {
      const sectionId = sectionDragRef.current;
      const target = sectionDropRef.current;
      endSectionDrag();
      if (target) commitSectionMove(sectionId, target);
      return;
    }
    const cardId = dragRef.current;
    const target = dropRef.current;
    endDrag();
    if (cardId && target) commitMove(cardId, target);
  };

  const deleteSet = () => {
    askConfirm({
      title: `Delete “${set.title}”?`,
      body: "The set and all its cards are removed. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
      onConfirm: () => {
        void deleteFlashcardSet(set.id).then(() => {
          toast(`Deleted “${set.title}”`);
          onDeleted();
        });
      },
    });
  };

  const deleteSection = (sectionId: string, name: string) => {
    askConfirm({
      title: `Remove the “${name}” section?`,
      body: "Its cards stay in the set and move to No section.",
      confirmLabel: "Remove",
      danger: true,
      onConfirm: () => void removeFlashcardSection(set.id, sectionId),
    });
  };

  return (
    <div className="flashcards fc-editor">
      <div className="fc-editor-head">
        <button className="icon-btn" onClick={() => void finish()} title="Back to set" aria-label="Back to set">
          <ChevronLeft size={16} />
        </button>
        <input
          className="fc-title-input"
          value={title}
          aria-label="Set title"
          placeholder="Set title"
          onChange={(event) => setTitle(event.target.value)}
          onBlur={saveTitle}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <button
          className="btn sm"
          onClick={() => {
            void finish().then(() => openStudy(set.id, "flip"));
          }}
          disabled={readyDrafts === 0}
          title={
            readyDrafts > 0
              ? "Save and study this set"
              : "Add a finished card before studying"
          }
        >
          <Layers size={12} /> Study
        </button>
        <button className="icon-btn" onClick={deleteSet} title="Delete set" aria-label="Delete set">
          <Trash2 size={13} />
        </button>
        <button className="btn sm primary" onClick={() => void finish()}>
          <Check size={12} /> Done
        </button>
      </div>

      <div className="fc-editor-tools">
        <div className="swatches fc-swatches" aria-label="Set color">
          {PALETTE.map((color) => (
            <button
              key={color}
              className="swatch"
              style={{ background: color }}
              data-active={set.color === color}
              title={color}
              aria-label={`Use ${color}`}
              onClick={() => void updateFlashcardSet(set.id, { color })}
            />
          ))}
        </div>
        <div className="spacer" />
        <button className="btn sm" onClick={() => setAddingSection(true)}>
          New section
        </button>
      </div>

      {addingSection && (
        <div className="fc-section-add">
          <input
            className="input"
            autoFocus
            value={sectionName}
            aria-label="New section name"
            placeholder="Section name, e.g. Cell parts"
            onChange={(event) => setSectionName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void addSection();
              if (event.key === "Escape") {
                setAddingSection(false);
                setSectionName("");
              }
            }}
            onBlur={() => {
              if (!sectionName.trim()) setAddingSection(false);
            }}
          />
          <button
            className="btn sm primary"
            onClick={() => void addSection()}
            disabled={!sectionName.trim()}
          >
            Add
          </button>
        </div>
      )}

      <div className="fc-edit-columns fc-edit-columns-mobile" aria-hidden>
        <span>Question or word</span>
        <span>Answer or definition</span>
      </div>

      {groups.map((group, groupIndex) => (
        <section
          className="fc-edit-group"
          key={group.id ?? "unsectioned"}
          data-fc-group={group.id ?? ""}
          data-drop-group={
            drop?.groupId === group.id && drop.edge === "end" ? "true" : undefined
          }
          data-section-dragging={
            group.id != null && sectionDragId === group.id ? "true" : undefined
          }
          data-section-drop={
            sectionDrop?.sectionId === group.id ? sectionDrop.edge : undefined
          }
          onDragOver={onGroupDragOver}
          onDrop={onGroupDrop}
        >
          {group.name && group.id ? (
            <div className="fc-edit-group-head">
              <button
                type="button"
                className="fc-section-drag"
                draggable
                aria-label={`Reorder ${group.name} section`}
                title="Drag to reorder. The arrow keys move one step."
                onDragStart={(event) => startSectionDrag(event, group.id!)}
                onDragEnd={endSectionDrag}
                onPointerDown={(event) => startTouchDrag(event, "section", group.id!)}
                onPointerMove={moveTouchDrag}
                onPointerUp={endTouchDrag}
                onPointerCancel={cancelTouchDrag}
                onLostPointerCapture={cancelTouchDrag}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    moveSectionStep(group.id!, event.key === "ArrowUp" ? -1 : 1);
                  }
                }}
              >
                <GripVertical size={11} />
              </button>
              <input
                className="fc-group-input"
                defaultValue={group.name}
                aria-label="Section name"
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  if (!name) {
                    event.currentTarget.value = group.name ?? "";
                    return;
                  }
                  if (name !== group.name) void renameFlashcardSection(set.id, group.id!, name);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
              <span className="fc-group-count">{group.cards.length}</span>
              <button
                className="icon-btn"
                title="Remove section"
                aria-label={`Remove the ${group.name} section`}
                onClick={() => deleteSection(group.id!, group.name!)}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ) : (
            set.sections.length > 0 && (
              <div className="fc-edit-group-head">
                <span>No section</span>
                <span className="fc-group-count">{group.cards.length}</span>
              </div>
            )
          )}

          <div className="fc-edit-columns" aria-hidden>
            <span>Question or word</span>
            <span>Answer or definition</span>
          </div>

          {group.cards.map((card, position) => (
            <div
              className="fc-edit-row"
              key={card.id}
              data-fc-card={card.id}
              data-dragging={dragId === card.id ? "true" : undefined}
              data-drop={drop?.rowId === card.id ? drop.edge : undefined}
            >
              <button
                type="button"
                tabIndex={-1}
                className="fc-drag"
                draggable
                aria-hidden="true"
                title="Drag to reorder or move to another section"
                onDragStart={(event) => {
                  // A finger drag already owns this gesture; do not start a
                  // second, native drag on top of it.
                  if (touchDrag.current) {
                    event.preventDefault();
                    return;
                  }
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", card.id);
                  const row = event.currentTarget.closest<HTMLElement>(".fc-edit-row");
                  if (row) event.dataTransfer.setDragImage(row, 24, 24);
                  dragRef.current = card.id;
                  setDragId(card.id);
                  setDropTarget(null);
                }}
                onDragEnd={endDrag}
                onPointerDown={(event) => startTouchDrag(event, "card", card.id)}
                onPointerMove={moveTouchDrag}
                onPointerUp={endTouchDrag}
                onPointerCancel={cancelTouchDrag}
                onLostPointerCapture={cancelTouchDrag}
              >
                <GripVertical size={13} />
              </button>
              <input
                className="input fc-term-input"
                value={fieldValue(card, "term")}
                aria-label="Question or word"
                placeholder="Question or word"
                autoFocus={focusId === card.id}
                onChange={(event) => setField(card, "term", event.target.value)}
                onBlur={() => saveCard(card)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
              <input
                className="input fc-def-input"
                value={fieldValue(card, "definition")}
                aria-label="Answer or definition"
                placeholder="Answer or definition"
                onChange={(event) => setField(card, "definition", event.target.value)}
                onBlur={() => saveCard(card)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                    void addCard(group.id);
                  }
                }}
              />
              {(groupIndex > 0 ||
                position > 0 ||
                groupIndex < groups.length - 1 ||
                position < group.cards.length - 1) && (
                <span className="fc-row-reorder">
                  <button
                    type="button"
                    className="icon-btn"
                    title={`Move ${card.term.trim() || "card"} up`}
                    aria-label={`Move ${card.term.trim() || "card"} up`}
                    disabled={groupIndex === 0 && position === 0}
                    onClick={() => moveCardStep(group, groupIndex, card, position, -1)}
                  >
                    <ChevronUp size={11} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={`Move ${card.term.trim() || "card"} down`}
                    aria-label={`Move ${card.term.trim() || "card"} down`}
                    disabled={
                      groupIndex === groups.length - 1 &&
                      position === group.cards.length - 1
                    }
                    onClick={() => moveCardStep(group, groupIndex, card, position, 1)}
                  >
                    <ChevronDown size={11} />
                  </button>
                </span>
              )}
              <button
                className="icon-btn fc-row-del"
                title="Delete card"
                aria-label="Delete card"
                onClick={() => void deleteFlashcard(card.id)}
              >
                <X size={12} />
              </button>
            </div>
          ))}

          <button className="fc-add-card" onClick={() => void addCard(group.id)}>
            <Plus size={11} /> Add card
          </button>
        </section>
      ))}

      <div className="fc-editor-foot">
        <span>
          {readyDrafts} {readyDrafts === 1 ? "card" : "cards"} ready to study
          {set.sections.length > 0
            ? ` · ${set.sections.length} ${
                set.sections.length === 1 ? "section" : "sections"
              }`
            : ""}
        </span>
        <span className="fc-editor-hint">
          <GripVertical size={11} /> Drag a card or a section by its grip. The
          arrows move a card one step.
        </span>
      </div>
      <div className="fc-math-hint">
        Math: <code>$x^2$</code> inline · <code>$$…$$</code> on its own line. The
        card list, flip deck and quiz draw it.
      </div>
    </div>
  );
}
