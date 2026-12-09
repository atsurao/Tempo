# Tempo — Plan & Timeline

> Working name. One app for calendar, tasks, notes, reminders, and focus — built for students, owned by you.

## Status — first slice shipped

Platform decision: **Tauri desktop shell** with a React/TypeScript frontend and
local IndexedDB storage. Layout: **presets + resizable panes**. Build style:
calendar + tasks slice first.

Shipped in this first pass: phases 0–4 plus most of 5 (presets, resizable
columns and panes, editable titles, accent/density/corner theming). Notes, focus
timer, Today dashboard, command palette, natural-language quick add, reminders,
recurrence with per-occurrence overrides, JSON export, and a packaged desktop
build are all in. Remaining for v1: free-form pane dragging, `.ics` import,
a mobile/narrow layout, and a broader test pass. See `Tempo/README.md` for usage.

---

## 1. The idea in one line

**A day planner that treats time and tasks as the same thing.** An event is a block of time; a task is a block of time you haven't placed yet. Everything else — notes, reminders, study timers — attaches to those blocks.

That single decision is what makes this feel like one app instead of five glued together.

---

## 2. Design principles

1. **One model, many views.** Every view (day, week, month, agenda, board, today) is a lens on the same data. Complete a task in the board, it ticks off in the calendar.
2. **Minimal by default, deep on demand.** Clean surface; details appear in a popover, not a new page. Nothing modal-blocks you.
3. **Keyboard first.** `⌘K` command palette, quick-add from anywhere, single-key navigation in calendar. Mouse is optional.
4. **Calm visuals.** One accent color, three type sizes, hairline borders, no gradients or drop shadows except for elevation on drag. Light + dark + compact/comfortable density.
5. **Yours, offline.** Data lives on your device. Works with no network. Sync is additive, never required.
6. **Expandable, not configurable-to-death.** Customization that changes *how you work* (layout, colors, density, week start, working hours) — not 200 toggles.

---

## 3. Scope

### v1 — "I can delete my other apps"
**Calendar**
- Day / Week / Month / Agenda / Year-heatmap views
- Create, edit, delete by drag; resize to change duration; drag between days
- All-day and multi-day events, overlapping-event layout
- Recurrence: daily/weekly/monthly/yearly, interval, weekday selection, end date/count, "this event only / this and following / all"
- Per-event reminders (at time, 5m/15m/1h/1d before), snooze
- Categories with colors, descriptions, locations, links
- Natural-language quick add ("chem lab fri 2pm for 90m")
- Time zones + DST-correct math

**Tasks**
- Projects/categories + tags, priority, notes, checklists
- Nested subtasks (arbitrary depth) with roll-up progress
- Due dates + times, reminders, recurring tasks
- List view, board (kanban by status), and "unscheduled" tray
- Drag a task onto the calendar → it becomes a time block (still a task)
- Estimate vs. actual time, completion history

**Notes**
- Markdown editor, linked to any event/task/project
- Daily note (auto-created, one per day)
- Backlinks + full-text search

**Focus**
- Pomodoro / stopwatch / custom intervals
- Attach a session to a task; log actual time against estimates
- Today's study total, streaks

**Today dashboard**
- Next up, today's timeline, overdue, focus queue, daily note, timer
- This is the screen you open in the morning and after class

**Reminders** — unified inbox: events, tasks, habit nudges; browser notifications + in-app toasts.

**Also** — `⌘K` palette, global search, undo for destructive actions, import/export JSON + `.ics`, PWA installable + offline, keyboard cheat sheet.

### v2 — after v1 is pleasant to use
Habits & streaks · grade/GPA tracker with assignment weightings · flashcard spaced repetition · syllabus → deadline import · Canvas/Google Calendar two-way sync · shared calendars · templates · analytics (time by category, estimate accuracy) · mobile-first companion · multi-device sync + accounts.

### Explicitly not built
Team chat, email client, video calls, project management for teams, AI chat bolted on. If AI appears later it should do one thing well (e.g. "turn this syllabus into deadlines").

---

## 4. Architecture

```
React 19 + TypeScript + Vite
├─ State:     Zustand (view state, UI prefs)  |  Dexie live queries (data)
├─ Storage:   IndexedDB via Dexie  →  localStorage for UI prefs
├─ Dates:     date-fns + rrule.js (recurrence expansion, exceptions)
├─ Style:     Tailwind v4 + CSS custom properties (theme tokens)
├─ Notify:    Web Notifications + service worker + in-app toast queue
├─ Search:    in-memory inverted index over titles/notes/tags
└─ Tests:     Vitest (recurrence, task tree, date math) + Playwright later
```

**Why local-first:** no backend to maintain while it's just for you; instant, offline, private. Dexie's schema versioning gives clean migrations when sync arrives in v2.

### Data model (core)
One `items` store with a `type` discriminator, so any view can query uniformly:

| field | purpose |
|---|---|
| `id, type` | `event \| task \| note \| block` |
| `title, body` | body = markdown for notes |
| `start, end, allDay` | calendar placement |
| `dueAt, completedAt, status` | task lifecycle |
| `parentId, order` | subtask tree + manual ordering |
| `projectId, tagIds[]` | grouping |
| `priority, estimateMin, actualMin` | planning + focus log |
| `rrule, exdates[], recurrenceParentId` | recurrence + per-instance overrides |
| `reminders[]` | `{ offsetMin, channels[] }` |
| `color, location, url` | presentation |
| `createdAt, updatedAt, deletedAt` | soft delete → undo |

Separate stores: `projects`, `tags`, `notes` (or `items` type=note), `focusSessions`, `settings`, `reminderQueue`.

**Recurrence strategy:** store the rule, expand lazily per visible range (cap the window), materialize overrides only when a single instance is edited. This is the part most calendar apps get wrong — it gets its own test suite.

---

## 5. Interface

```
┌──────────────────────────────────────────────────────┐
│  ◐ Tempo     [Today]  ‹ ›   Oct 2026    ⌘K   ⚙       │  app bar
├────────┬─────────────────────────────────────────────┤
│        │                                             │
│ Today  │        workspace (panes)                    │
│ Calendar│       ┌──────────────┬────────────┐        │
│ Tasks  │        │  week grid   │  today     │        │
│ Notes  │        │              │  tasks     │        │
│ Focus  │        └──────────────┴────────────┘        │
│        │                                             │
├────────┴─────────────────────────────────────────────┤
│  ● focus 25:00   ·   3 tasks left   ·   synced       │  status bar
└──────────────────────────────────────────────────────┘
```

- **Left rail:** collapsible, draggable tab reordering. Rail can collapse to icons or hide entirely.
- **Panes:** v1 ships a small set of **layout presets** (Focus / Split / Planning / Review) plus **resizable splits** between panes and per-pane view switching. Free-form drag-anywhere grid layout is Phase 5 — presets first, because a layout engine that doesn't fight you is worth more than one that does.
- **Customization:** accent color (presets + custom), density, corner radius, week start, working hours, visible hours in day view, event color source (project vs. manual), sidebar order.
- **Motion:** 120–180ms, only for things that change state (pane resize, item drag, view swap). Respect `prefers-reduced-motion`.

---

## 6. Timeline

Sessions are focused build passes; each ends with something runnable.

| Phase | Deliverable | Est. |
|---|---|---|
| **0 · Foundation** | Vite/TS scaffold, theme tokens + dark mode, app shell (rail, app bar, status bar, pane layout), Dexie schema, seed data, `⌘K` skeleton | 1 session |
| **1 · Calendar engine** | Month/week/day/agenda grids, event CRUD, drag-create/resize/move, recurrence + exceptions, reminders, categories & colors | 2 sessions |
| **2 · Tasks** | Task CRUD, subtask tree, progress roll-up, projects/tags/priority, list + board views, due dates & reminders, recurring tasks | 2 sessions |
| **3 · Integration** | Time-blocking (drag task → calendar), unified item popover, Today dashboard, search, undo | 1–2 sessions |
| **4 · Notes + Focus** | Markdown notes, daily note, links to items, pomodoro/stopwatch with session logging | 1 session |
| **5 · Layout & theming** | Layout presets, resizable panes, draggable rail tabs, accent/density customization, shortcuts sheet | 1–2 sessions |
| **6 · Ship-ready** | PWA + offline, notifications hardening, export/`.ics`, empty states & onboarding, test pass, perf | 1 session |

**Total: ~9–11 sessions.** Working order matters: calendar engine → tasks → integration, because integration is where the product either clicks or doesn't, and it needs both halves real.

### Risks & how they're handled
- **Recurrence edge cases** (DST, "this instance only", month-end) — isolated module, property-tested before it touches UI.
- **Drag-and-drop** is the highest-complexity interaction — one shared drag layer, used by both calendar and board.
- **Notification reliability** in browsers — in-app reminder queue is the source of truth; OS notifications are best-effort, with a visible "notifications blocked" state.
- **Feature sprawl** — v1 is defined above; anything else goes to v2.
- **Performance** — month view caps rendered cells; search index is built incrementally, not per keystroke.

---

## 7. Open decisions

1. **Platform:** local-first PWA (recommended for v1) vs. desktop app (Tauri) vs. cloud + accounts from day one.
2. **Layout ambition in v1:** presets + resizable panes (recommended) vs. full free-form grid layout immediately.
3. **Build order:** whole v1 before review, or a working calendar + tasks slice first for hands-on feedback.

---

## 8. Definition of done for v1

Open the app Monday morning: today's classes and deadlines are there, tomorrow's work is scheduled, overdue items are obvious, a note catches what the professor said, a timer runs while you study — and you never opened a second app to do any of it.
