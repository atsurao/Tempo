# Changelog

Notable changes per release. Versions follow `major.minor.patch`; the same
number is kept in `package.json`, `src-tauri/tauri.conf.json` and
`src-tauri/Cargo.toml`.

## Unreleased

## 0.8.0 — 2026-12-12

### Added

- **Math**: notes, flashcard fields and item notes accept MathJax-style TeX.
  `$x^2$` and `\(x^2\)` are inline; `$$…$$` and `\[…\]` on their own lines are
  display blocks. Notes draw it in Preview, cards draw it in the card list, the
  flip deck, the quiz prompt, every answer choice and the “I don't know” answer,
  and an item's notes show a live math preview under the field. KaTeX renders
  from the bundle, so it works offline. Money such as “$5 and $10” stays text,
  and bad TeX is shown in the danger colour instead of breaking the page.
- **Updates**: Settings → About shows the installed version, can check GitHub
  for the newest published release on demand, and can check at launch (off by
  default, at most once a day). A newer release offers a Download button and
  its notes. Checks send nothing but the request to `api.github.com`.

## 0.7.1 — 2026-12-09

### Added

- **Flashcards**: A quiz can now **Skip** a card, which moves it to the end of
  the round, or answer **I don't know**, which marks the card wrong, shows the
  correct answer, and keeps its place in the round.

## 0.7.0 — 2026-12-09

### Added

- **Flashcards**: create a set for one subject, split it into sections, and
  write each card as a question/answer pair in two columns. Open the set to read
  the full list, or use the pencil to edit it in place. Sections show as headings;
  drag a card by its handle to reorder the list or move it into a section, with a
  finger on the phone as well as a mouse; the up/down arrows move a card one step
  and can cross a section edge. Drag a section by its grip to reorder the
  sections, or focus the grip and use the arrow keys. In-order study follows the
  saved section order. **Study** sits at the top
  of the editor. Study in **Flip** mode, where a stack of cards turns the top
  card and files it away. **Quiz** opens a setup screen for the card scope, the
  prompt side, the order and whether the three wrong answers come from the whole
  set or only from the card's section. Then start the quiz. Leaving a running
  quiz, switching to Flip or restarting asks before it throws the score away.
  Results offer a fresh run or a retry of only the missed terms. Sets and cards
  are included in JSON backups and folder sync.
- The manager now records a one-sentence reason for each action and shows it
  in Activity, instead of a generic label. Every write tool requires that line
  from the model; older proposals keep their existing rationale.
- Activity starts with a last-seven-days report: what applied itself, what you
  approved, what was undone, dismissed or corrected by action class, and tokens
  per day.
- Applied rows in Activity now offer **Correct** (opens the item and records the
  save as an edit) beside Undo. Undo also counts as a correction when the
  manager decides how much to trust that kind of action. The manager digest is a
  button that opens the queue, and desktop notifications point to Manager for
  review or undo. A pause now stops writes from a run that is already in flight,
  and a pinned **Never** trust row can no longer be relearned by accepts.

### Changed

- JSON backups and folder sync move to data version 8 to carry flashcard sets
  and cards. Older backups and journals still import.
- The manager now acts on the best reading of a request instead of asking:
  when a start or end time, duration or exact day is missing, it picks the
  most reasonable option from the calendar, free slots and known preferences
  and names the assumption. It asks at most one question per request, and the
  run that follows an answer cannot ask again — it chooses a default and
  finishes.
- Work with no time can now become a real task: the manager has a `createTask`
  tool. Scheduling words (schedule, book, class, study, appointment) still
  become events with a default slot; work verbs (finish, submit, review) become
  tasks.
- The mail extractor follows the same policy. It sees the week's calendar and
  uses the first free hour when a message names a day but no time, instead of
  asking for a detail it can default.
- The calendar line now carries a concrete 09:00 epoch example, so a default
  time can be copied instead of converted from UTC by hand.

### Fixed

- The manager no longer adds its own scheduled review to the calendar. The
  morning and evening prompts used to start with “Morning sweep” and “Evening
  sweep”, which the model sometimes turned into events. Scheduled runs now say
  the review is not a calendar item, and a hard guard rejects review labels and
  time-only edits to existing review rows.
- A manager question now ends its run instead of asking the provider for one
  more message, which Groq rejected with `output_parse_failed` after the model
  had already asked. Answering a question now starts a new run with the
  original request and the answer, so the manager carries on instead of
  recording the answer and stopping. The card stays in place with a progress
  line while that run works, and a run that cannot start leaves the answer
  ready to retry rather than closing the card. New cards quote your original
  request instead of the manager's internal follow-up text.
- A provider that rejects the model's closing message after a run already
  recorded proposals no longer turns that run into an error; the proposals are
  kept and the run closes with what it did.
- One quick-add run records one version of an item: if the model offers an
  alternate time or a second proposal with the same title, the extra is
  skipped and the run's action count matches the cards it produced.
- A quick-add that ended with “Nothing to do” is retried once with the best
  defaults, so a clear request no longer dead-ends without a question or a
  proposal.
- A quick-add that names several times or days records each one; the duplicate
  guard now applies only to one-item text. An event dated on a day, or started
  at a time, the text did not name is skipped instead of stored, which catches
  the occasional UTC conversion.
- A rejected model generation is retried once before any action, so one bad
  tool call no longer makes the person retype the request.
- A finish summary that arrives as a JSON blob is unwrapped, so the card shows
  the sentence instead of `{"itemIds":…}`.
- Manager questions no longer fail with a provider 400 when the model emits
  `null` for an omitted preset-answer list. Optional tool arguments now admit
  null in the schema and are normalized before use.

## 0.6.1 — 2026-12-07

### Added

- The desktop **Manager** button now carries a live badge for queue items
  waiting on your decision. Questions and proposals count; changes the manager
  applied or that were already decided do not.

### Fixed

- Manager **Quick add** and **Ask** now find Node.js installed by Homebrew, nvm,
  fnm, Volta, mise or asdf, and reuse the Node already recorded by the
  LaunchAgent. A Finder-launched app no longer fails with “could not start
  tempo-agent: No such file or directory” just because it gets a smaller PATH
  than the terminal. The agent build path is still chosen in Manager → Settings.

## 0.6.0 — 2026-12-07

### Added

- **Sound effects** for starting, pausing and resetting the focus timer, focus
  and break completion, reminders, completed tasks, habits and goals, failed
  actions and successful settings changes. The cues are synthesized, so they
  work in both the Mac and iPhone apps without extra files. Settings →
  Notifications has a **Play sound effects** switch.
- **Auto-start next cycle** in the Focus pane starts the break after focus and
  the next focus after the break. The choice and the selected 25/5, 50/10 or
  15/3 preset persist between launches. With it off, the next phase is still
  loaded and waits at its full length.
- The **manager** opens from a button directly above Settings in the desktop
  sidebar. On a phone it is not offered; the More sheet explains that the queue
  and questions live in Tempo on the Mac.

### Changed

- Notifications now sit above Settings and other blurred dialog backdrops, so
  an alert stays readable while one is open.
- Focus sessions record whether they were focus or break time. Breaks remain in
  the session log but no longer count toward **Focused today**.

### Fixed

- A completed pomodoro always advances to the next phase, even when automatic
  start is off, so “Start” no longer repeats the phase that just ended.
- The global timer uses one scheduled completion timeout instead of waking the
  whole app every second while it is idle.

## 0.5.0 — 2026-12-06

### Added

- A background **manager** that keeps the week current: the first run after
  05:00 and after 17:00 looks at the next few days, and every half hour it can
  poll Gmail labels you choose. It adds, moves and completes items through a
  proposal layer, so every change is auditable and undoable.
- A **review queue**, **activity log**, question cards, a digest line and a
  **What it knows** page under Manager settings. Edits made before accepting
  become preference suggestions; trust is earned per action class and can be
  pinned to Always ask or Never.
- **Ask**: one question, one read-only answer that cites the items it used.
  Reachable from the Manager page and with a leading `?` in ⌘K. Questions have
  their own daily budget and can never write.
- Optional **email**: watched Gmail labels only, IMAP with an app password,
  envelope and at most an 8 KB `PEEK` snippet, a cursor and a ledger so a
  message is never proposed twice. Tier 1 proposes events, tasks and questions;
  Tier 2 proposes label and archive, and only allowlisted senders can ever earn
  auto-archive. Every card carries the message id it came from.
- The agent's LaunchAgent, `install` / `uninstall`, status, a stale-safe lock,
  Run now, quiet hours, paused, token budgets and per-run write caps. A
  missing key leaves a visibly paused run instead of silence.

### Fixed

- The pull-to-sync pill is centered from the first pixel of the drag; the
  pane's entry animation no longer displaces it briefly.
- iOS sync can write its journal files again. New batches, snapshots and the
  temporary file behind each write are coordinated as plain creates instead
  of replacements of a file that does not exist, and a failed write refreshes
  a dropped folder handle once before giving up.
- A manual sync whose pass leaves batches queued now says how many are still
  waiting instead of reporting that everything is up to date.

## 0.4.0 — 2026-11-30

### Added

- A **Sync now** button in the desktop top bar runs a full pass in one click.
  On a phone, pull down from the top of Today, Tasks, Habits and the other
  views, or use the sync button beside the calendar's zoom controls.

## 0.3.9 — 2026-11-15

### Added

- Every time picker now offers every minute of the hour instead of five-minute
  steps, including event times, due times and task blocks.
- The postpone menu now includes **Today** alongside tomorrow, three days, next
  week and the date picker.
- Events can span multiple days. The event editor now has separate start and end
  dates, so an all-day event can cover a range of days and a timed event can run
  from the evening of one day into the morning of the next.

### Fixed

- Repeating all-day events keep their full multi-day span on every occurrence.
  Older all-day events whose end was stored at the next midnight stay one day.
- iOS sync no longer mistakes a temporarily inaccessible iCloud bookmark for a
  missing workspace. It reads the file through the coordinated path, refreshes
  the saved folder handle in place, and retries before reporting it missing.

## 0.3.8 — 2026-11-06

### Added

- Tasks can be duplicated from the quick-look menu on desktop and by
  right-clicking or tap-and-holding a task on a phone.
- Overdue tasks now offer a **Postpone** button in the task list, Today pane,
  board and timeline. It opens a date menu with tomorrow, three days, next week
  and a date picker, preserving the original time of day. Every move can be
  undone from the toast.
- The calendar's all-day band can be dragged taller when it overflows, and it
  scrolls independently of the timed calendar below. A band with no overflow
  keeps its natural height with no handle and no scrolling.
- On phones, task and event quick-look sheets, postpone menus and the sort/filter
  sheet can be dismissed by swiping down on the grabber. A short pull springs
  back instead of closing.

### Changed

- Completing a task animates it out of the task list and Today, and removes it
  from the calendar's all-day band after the same short exit animation.

### Fixed

- Leaving a view during a task's completion animation still completes the task.
- Completed timed tasks leave Today's timeline instead of returning checked
  after their exit animation.
- Duplicating an all-day or end-of-day item keeps the copy on the same day.
- **Show schedule** now honors one-off session edits and deletions.
- Resizing the calendar's all-day band cleans up its drag listeners when the
  calendar closes mid-drag.
- Sync can read existing journals from data version 5, so folders created
  before timetable exceptions continue to work.
- A change from another device no longer appears as a conflict just because
  this device created the row, or because the other device deleted a row this
  device had not edited. Synced rows now carry a causal clock, so editing after
  pulling the other device's latest revision is recognized as a later change;
  genuinely simultaneous edits still keep a recoverable copy.

## 0.3.7 — 2026-11-05

### Added

- Timetable occurrences can now be changed one at a time. Right-click or
  tap-and-hold a schedule event to edit its title, place or time for that date,
  or to delete just that occurrence. Both paths say plainly that the weekly
  timetable and every other week stay unchanged, and a deletion can be undone.

### Fixed

- Desktop pane splitters follow the pointer from where it was grabbed instead
  of jumping before the drag begins.
- Opening the calendar returns to the current week. On phones the week is
  aligned to today; on the desktop it stays aligned to the start of the week.
- The tasks page's **Next 7 days** view now includes tasks due today.

## 0.3.6 — 2026-11-02

### Changed

- Repository cleanup: removed the unused legacy month/week scroll-snap helpers
  and their tests, along with 57 stale development screenshots and stray macOS
  metadata. Active sync test harnesses and platform assets were kept.

## 0.3.5 — 2026-11-02

### Added

- Tags are now a live collection. The task page's **Sort & tags** menu can
  order work by tag and narrow the list to one tag, while the desktop sidebar
  gains a fold-out tag index with task/event counts. Selecting a tag opens the
  task page already filtered; selecting an item in the editor adds it to that
  tag's collection, including events.
- Tags can be renamed, recoloured or deleted from their context menu: right-
  click a tag in the sidebar or **Sort & tags** menu on desktop, or long-press
  it on the phone. Deleting a tag removes only its memberships and the tag
  itself; tagged tasks and events are kept.
- Subtle interaction motion across desktop and phone: completed checks land,
  progress bars catch up, active navigation responds, and tag lists unfold
  with a short stagger. Reduced-motion preferences continue to disable it.

### Fixed

- Task tags now occupy their own full-width row directly under the title, so
  their left edge never shifts with a due date or other metadata. Completion
  percentages stay in the same left-aligned progress block. Board cards follow
  the same order.
- Renaming a tag on mobile keeps the tag sheet open while the software keyboard
  opens and resizes the viewport, so the name can actually be edited.

## 0.3.4 — 2026-11-01

### Added

- Desktop: drag a view from the sidebar onto the workspace to open it as a
  pane. Drop on the left or right side to split the workspace like window
  snapping; drop in the center to add a pane without forcing a half split.
- The Tempo icon in the title bar opens an About card on both Mac and iPhone,
  with the app icon, build version, copyright and license.

## 0.3.3 — 2026-11-01

### Fixed

- Tasks due today no longer disappear from Today or the calendar on a 25-hour
  daylight-saving fall-back day. Day boundaries now use the real end of the
  local day instead of adding a fixed 24 hours, which had cut off the final
  hour and with it the default 23:59 due time. The same fix covers the agenda,
  widgets, Today badges, and the next-event status bar.

## 0.3.2 — 2026-11-01

### Added

- Sync now resolves concurrent edits automatically. When two devices change
  different fields of the same row, both changes are combined into one new
  revision and published, so every device and snapshot converges without
  manual work. Tag, member and weekday lists combine as sets.
- The sync summary reports how many edits were combined.

### Changed

- A true collision (both devices changed the same field) still applies the
  deterministic writer winner, but keeps the local copy available to restore.

## 0.3.1 — 2026-11-01

### Fixed

- Week view: Today opens the correct week on the phone, where the layout gives
  every day a fixed 108 px column instead of the fit calculation's ~54 px.
- Week view: the first day of the week is fully visible beside the pinned time
  gutter instead of being clipped by it.

## 0.3.0 — 2026-11-01

### Added

- Project editors set a default calendar and can be opened from the project's
  context menu, with name, colour, start, finish and working days in one place.
- Gantt outline rows drag to reorder among their siblings.
- Task lists sort by due date, priority, title or age as well as manual order.
- A generated US holiday calendar — federal days, Easter, Valentine's, Halloween,
  Thanksgiving, Black Friday and more — toggled from the calendar toolbar.
- A widget board with five glances: today at a glance, today's tasks, today's
  calendar, the whole day, and next up.

### Changed

- The month view is one continuous run of weeks with a month label that follows
  the scroll, instead of repeating weeks at every month boundary.
- Task metadata keeps tags beside the due date and left-aligned in every row.
- Archiving a project asks for confirmation first.
- The iOS app icon now uses the same Tempo artwork as the Mac app.

### Fixed

- Weeks at month boundaries no longer appear twice in the month view.

## 0.2.0 — 2026-10-30

### Added

- **iPhone shell**: the same workspace in a phone layout — bottom tabs, one view
  at a time, full-height editors, bottom action sheets in place of right-click
  menus, and tap targets for calendar events, month cells and Gantt rows.
- **Navigation settings**: Settings → Navigation chooses which views appear in
  the phone's bottom bar (four beside More) and the desktop sidebar, reorders
  them, and resets to the defaults. Each device keeps its own navigation, and
  views turned off the bar stay reachable under More.
- **In-place tab editing**: a long press on the phone's bottom bar turns it into
  an editor — drag tabs to reorder, tap × to move one under More, and Add a view
  back without opening Settings.
- **Sectioned phone sheets**: long sheets split into named tabs (item editor,
  Settings → Data and Sync, weekly schedule, delegation, project team), and long
  action sheets keep secondary actions behind a More page.
- **iOS sync folder picker**: Settings → Sync uses the Files app's
  security-scoped folder picker and keeps the bookmark across launches. On the
  phone, automatic backups live in Tempo's Documents folder, visible in Files.
- **iOS build target**: a Tauri iOS project, `Info.ios.plist` with file sharing
  enabled, and `docs/iphone.md` for installing a personal build with a free
  Apple ID.

### Changed

- **Sync uses a shared folder, not iCloud**: choose the local folder that
  iCloud Drive, Dropbox, Google Drive, Syncthing or another file-sharing app
  already keeps in step. Tempo only reads and writes journal files in that
  folder; it no longer requests an iCloud container, inspects upload state or
  opens iCloud Settings.

## 0.1.1 — 2026-10-28

### Added

- **First-run setup**: a short wizard for theme, accent and clock, the backup
  folder, and starting blank, importing `.ics` calendars or restoring an
  automatic snapshot or a Tempo JSON backup — each import gets a name and colour
  before it lands.
- **Restore from setup**: the first-run **Restore a backup** option lists the
  automatic snapshots in the backup folder, newest first, with dates, counts
  and indexed names. Pick one and restore, or choose a JSON file from anywhere.
- **Welcome screen**: a brief launch card naming the app, what it does and the
  running version, with a switch to turn it off here or in Settings.
- **Automatic backups**: after edits settle, the workspace is written to
  `tempo-autosave.json` in a chosen folder (app data by default, or any folder
  such as iCloud Drive), atomically and with the previous copy rotated.
- **Backup history**: an hourly snapshot kept for two weeks in
  `tempo-history/` (capped at 336 files / 150 MB). Settings → Data → **Backup
  history** searches by name, date or time, previews a snapshot and restores
  it, keeping the replaced workspace as another snapshot first.
- **Reorderable sidebar lists**: calendars, projects and schedules drag within
  their own list with the same mechanic as the view buttons, and the order is
  persisted per row.
- **Settings sidebar**: settings are split into Appearance, Calendar, Tasks,
  Notifications, Data and Shortcuts. A search field at the top of the sidebar
  matches labels, descriptions and everyday words, then jumps to and flashes
  the matching row.
- **Settings → Data** shows the backup folder, last save time, a manual
  **Back up now** button, and **Run setup again**.
- **Reset all data**: a two-step confirmation in Settings → Data that deletes
  the workspace and preferences on this device, then reopens setup. A backup
  can be saved from the first step before anything is removed.
- **Habits**: a separate recurring category with week schedules, daily
  check-ins, streaks and a 30-day completion rate, in its own sidebar view.
- **Habits on Today**: today's habits sit in their own card under *Next up*,
  each checkable in place with its streak and a count of what is left.
- **Task time blocks**: a task can hold any number of calendar blocks, each
  addable, removable and repeatable on its own rule. Tasks no longer repeat
  themselves, and blocks are optional — a task can be due without being
  scheduled.
- **All-day due dates** for tasks: due on the day, with no clock time.
- **Due markers** in the calendar: a task's due date is flagged on its day even
  when the work is blocked out elsewhere.
- **Calendar right-click menu** on empty space: a new event or task at that
  slot, jump to the day, open the day view.
- **24-hour time** option in Settings, applied to every time label and time
  picker — the calendar, tasks, schedules, quick add, menus and the status bar.
- **`npm run release`**: one command bumps the version in all four places,
  promotes the changelog, runs the tests, builds the platform bundles and
  writes checksums next to them.

### Security

- Backups, history snapshots and exports are written `0600` (the history
  folder itself `0700`); backup folders are validated as absolute existing
  directories, never the disk root, and backup writes are atomic. Restoring a
  snapshot can only read a file inside the configured history folder.
- The packaged webview CSP now also forbids frames, child contexts, workers and
  media, and external links are length- and control-character-checked before
  the shell opens them.

### Fixed

- Tasks stays highlighted in the sidebar when it was opened from a calendar.
- Classes shorter than an hour no longer lose their room in the week view.
- A first launch can no longer fill the sample workspace twice when two windows
  open at once; the second waits instead of duplicating every calendar.

## 0.1.0 — 2026-10-17

First packaged build.

### Added

- Desktop bundles: macOS `.app`/`.dmg`, Windows NSIS installer, Linux `.deb`
  and `.AppImage`, with per-platform config files.
- JSON restore: import a backup and either **merge** it with this device or
  **replace everything**. Export now writes the file through the Rust shell, so
  it works in the packaged app where the webview cancels downloads.
- Persistent storage request so the webview is less likely to evict the
  database.
- External links open in the default browser instead of navigating the app.
- A Content Security Policy for packaged builds (and a relaxed one for dev).
- GitHub Actions release workflow that builds all three platforms on a tag.
- MIT license and this changelog.

### Notes

- Builds are unsigned and Apple Silicon only. macOS needs
  right-click → Open the first time.
- Calendar, tasks, notes and focus all still live in one local database; there
  is no sync between devices.
