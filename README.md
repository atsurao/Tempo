# Tempo

A local-first day planner with an optional AI manager. Tempo keeps your calendar, tasks, notes, flashcards, habits, projects, goals, and focus sessions in one place. It runs as a desktop app on macOS, Windows, and Linux, and on iPhone. The manager runs on macOS.

Tempo has no account, no server, and no telemetry. Your workspace stays on your device. You can sync devices with a folder you already use, such as iCloud Drive, Dropbox, or a network share.

## What it does

- **Calendar** — year, month, week, day, and agenda views. Drag to create, move, or resize events. Recurring events, all-day and multi-day events, and a live "now" line. Drag a task onto the calendar to block time for it.
- **Tasks** — calendars, tags, priorities, estimates, subtasks, due dates, and list, board, and timeline views. A task can have several time blocks, each with its own repeat rule.
- **Habits** — daily or weekly habits that are checked off one day at a time, with streaks and a 30-day completion rate.
- **Projects** — a plan with a start date, deadline, working days, task outline, progress, and a Gantt chart. Add finish-to-start dependencies, milestones, and people from the project roster.
- **Schedules** — a weekly timetable for a term. Add sessions on chosen weekdays, breaks that pause them, and a term strip. Hide a schedule to remove its sessions from the calendar and Today.
- **Notes** — a Markdown editor with preview, a daily note, and autosave.
- **Flashcards** — study sets split into sections, a two-column card list and editor, a stacked deck that flips and files cards away, and a multiple-choice quiz built from each set. Drag cards to reorder them or move them into a section, and drag a section by its grip to reorder sections. Study with the question or the answer first in the saved section order, or turn on Shuffle for a random deck.
- **Focus** — a pomodoro and break timer. Attach a task, keep a session log, and see the daily total.
- **Today** — opens on launch. Shows the next item, today's habits, the day's timeline, due and overdue tasks, and a focus queue.
- **Goals** — month, year, or open-ended goals. Goals appear in the calendar, agenda, and task timeline.
- **Manager (optional)** — an AI review queue. It proposes events, tasks, and changes. You review its work in the app and can undo changes for seven days.
- **Everywhere** — command palette (`⌘K`), natural-language quick add, reminders, dark mode, themes, JSON backup and restore, and `.ics` calendar import.

## How it works

Tempo is local-first. The app stores your workspace in IndexedDB on the device.

**Folder sync.** In Settings → Sync, choose a folder that a file-sharing app already keeps in step between devices. Tempo writes per-device journal files to that folder and reads files from your other devices. It never connects to iCloud, Dropbox, or another service directly. The folder can be in iCloud Drive, Dropbox, Google Drive, OneDrive, Syncthing, or a network share.

**The manager.** `tempo-agent` is a separate headless process. It joins the same sync folder as one more peer, reads the journal, and writes normal sync batches. The app is the review surface: Tempo → Manager shows proposals, activity, questions, "What it knows", and Ask. The manager runs at 07:30, 21:30, and every half hour for mail. It is optional and macOS-only.

**AI.** The manager works with any OpenAI-compatible endpoint. You set the base URL, model, and key. The key can stay in the macOS Keychain or in a local env file. Without a key, the manager stays paused.

## Requirements

- Node.js 20 or newer.
- Rust toolchain for desktop and iPhone builds.
- Xcode, XcodeGen, and CocoaPods for iPhone builds.
- macOS for the manager.
- On Linux, the WebKitGTK and AppIndicator development packages: `libwebkit2gtk-4.1-dev` and `libappindicator3-dev`.
- The app builds for macOS, Windows, and Linux. You can only build for the platform you are on. macOS builds are Apple Silicon only for now.

## Install

### 1. Get the code

```bash
git clone https://github.com/atsurao/Tempo.git
cd Tempo
```

### 2. Install both packages

The app imports the manager's source, and the manager uses Vite from the app. Install both before you build either one.

```bash
(cd tempo-agent && npm ci)
(cd Tempo && npm ci)
```

### 3. Run the app

```bash
cd Tempo
npm run dev
```

Open http://127.0.0.1:1420.

For the native desktop window:

```bash
npm run desktop
```

### 4. Build a desktop installer

```bash
npm run desktop:build
```

The installer lands in `Tempo/src-tauri/target/release/bundle`.

| Platform | Artifact |
| --- | --- |
| macOS | `.app` and `.dmg` |
| Windows | NSIS `.exe` |
| Linux | `.deb` and `.AppImage` |

The builds are unsigned. On macOS, open the `.dmg`, drag Tempo to Applications, then right-click Tempo → Open the first time. If macOS blocks it, run:

```bash
xattr -dr com.apple.quarantine /Applications/Tempo.app
```

On Windows, SmartScreen warns about an unknown publisher. Choose "More info" → "Run anyway".

On Linux, install `libwebkit2gtk-4.1-dev` and `libappindicator3-dev` first, then run `chmod +x` on the `.AppImage`.

### 5. iPhone

From the app folder (`Tempo/`):

```bash
npm run ios:init
open src-tauri/gen/apple/tempo.xcodeproj
```

Before you sign, set your own iOS bundle identifier in `src-tauri/tauri.ios.conf.json`. The current one belongs to the project owner.

Add your Apple ID in Xcode → Settings → Accounts. In Xcode, select the `tempo_iOS` target, open **Signing & Capabilities**, turn on **Automatically manage signing**, and choose your **Personal Team**.

Connect the iPhone with a cable, tap **Trust**, and turn on **Settings → Privacy & Security → Developer Mode**. Restart the phone when asked. Choose your iPhone in Xcode's destination menu.

Xcode's **Run** button cannot build this app on its own. From the app folder, run:

```bash
npm run ios:install -- "Your iPhone"
```

Use the name the phone shows in Xcode's device menu. The first build can take 5–15 minutes. The command builds, signs, and installs the app. No paid developer account is needed. A free Apple ID build expires after seven days. Use the same command after seven days to re-sign it. To debug in Xcode instead, run `npm run ios:dev -- --open`.

If the phone refuses to open the app, trust your Apple ID in **Settings → General → VPN & Device Management → Developer App**. The full guide is in [Tempo/docs/iphone.md](Tempo/docs/iphone.md).

## Set up the manager (optional)

The manager is a separate macOS process. It needs the app's sync folder and an AI endpoint.

### 1. Build it

From the repository root:

```bash
cd tempo-agent
npm run build
```

### 2. Choose a sync folder

Open Tempo → Settings → Sync and choose a folder. The app writes the path to `~/.config/tempo/agent.json` the first time you open Manager.

### 3. Add the AI settings

```bash
mkdir -p ~/.config/tempo
cp tempo-agent/agent.env.example ~/.config/tempo/agent.env
chmod 600 ~/.config/tempo/agent.env
$EDITOR ~/.config/tempo/agent.env
```

Set at least:

```dotenv
TEMPO_AI_BASE_URL=https://api.example.com/v1
TEMPO_AI_MODEL=
TEMPO_AI_API_KEY=
```

You can keep the key in the Keychain instead:

```bash
security add-generic-password -s tempo-agent -a ai -w 'sk-...'
```

### 4. Install the LaunchAgent

```bash
node tempo-agent/dist/cli.js install
```

This writes `~/Library/LaunchAgents/com.atsurao.tempo.manager.plist`, loads it, and logs to `~/Library/Logs/tempo-manager.out.log` and `.err.log`. To remove it:

```bash
node tempo-agent/dist/cli.js uninstall
```

### 5. Review its work

Open Tempo → Manager. You can pause the manager, review proposals, read the activity log, answer questions, and undo changes for seven days.

The manager does not send email, write to Google Calendar, open mail folders you did not name, fetch full message bodies, or apply irreversible changes. It stays paused without an AI key, and it does not install itself.

### Email (optional)

Email is off by default. To turn it on, set `TEMPO_EMAIL_ENABLED=1`, `TEMPO_IMAP_USER`, `TEMPO_IMAP_PASSWORD`, and `TEMPO_WATCH_LABELS` in the env file. Use a Gmail app password, not your account password. The manager opens only the labels you name, reads the envelope and at most an 8 KB snippet, and never marks mail as read. Workspace accounts that require OAuth are not supported.

The full settings and troubleshooting guide is in [tempo-agent/README.md](tempo-agent/README.md).

## First run

A new install opens a short setup flow. Pick a theme, accent, and clock. Choose where backups go. Then start blank, restore an automatic snapshot or a Tempo JSON backup, or import `.ics` calendars from Google, Apple, Outlook, or Fastmail.

Tempo opens Today on launch. Press `⌘K` for the command palette, `N` for a new task, `E` for a new event, `G` for a new goal, and `Q` for quick add.

## Your data

- Automatic backups go to a folder you choose. Tempo keeps two weeks of hourly snapshots. You can export and import JSON backups.
- Folder sync uses a folder you already trust.
- The manager keeps the AI key in the Keychain or a local env file. It sends AI requests only to the endpoint you choose.
- The manager keeps the Gmail app password in the local env file. For mail, it connects only to the IMAP server and reads only the labels you name.

## Current limits

- Builds are unsigned. macOS builds are Apple Silicon only.
- iPhone builds need Xcode. A free Apple ID build expires after seven days.
- Folder sync works in the desktop and iPhone apps. The browser build keeps its own local database.
- There is no Android app yet.
- `.ics` import works; `.ics` export is not built yet.

## Project layout

- `Tempo/` — the Tauri + React app.
- `tempo-agent/` — the headless manager.
- `Tempo/docs/` — iPhone and folder-sync guides.
- `PLAN.md` — the product plan.
- `SECURITY.md` — the security policy.

## Development

From the repository root:

```bash
cd Tempo
npm test          # tests
npm run typecheck # type check
npm run build     # frontend build
```

The app imports `../tempo-agent/src`, so install both packages before you run these commands.

## More docs

- [Tempo/README.md](Tempo/README.md) — app features, shortcuts, data, and development details.
- [tempo-agent/README.md](tempo-agent/README.md) — manager settings, email, commands, and troubleshooting.
- [Tempo/docs/iphone.md](Tempo/docs/iphone.md) — iPhone setup.
- [Tempo/docs/folder-sync.md](Tempo/docs/folder-sync.md) — folder sync design and merge rules.

## License

See [Tempo/LICENSE](Tempo/LICENSE) for the app license.
