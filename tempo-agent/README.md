# tempo-agent

The headless half of Tempo's manager. It joins the same sync folder the app
uses as one more peer, reads the journal, and writes normal
`tempo-sync-batch` files under `devices/tempo-agent/`. There is no server and
no second database.

The app (Tempo → Manager) is the review surface: a queue of proposals, an
activity log, questions, "What it knows", and Ask. The agent is what runs at
07:30, 21:30 and every half hour for mail.

## What it will not do

- Send email, write to Google Calendar, or touch a mailbox folder you did not
  name in `TEMPO_WATCH_LABELS`.
- Fetch a whole message body. It reads the envelope and at most an 8 KB
  snippet, with `PEEK` so nothing is marked seen.
- Apply anything irreversible. Deleting a series and everything on the
  hard-coded `never` list always waits for you. Settings can pin a class to
  **Never**; learning can never undo that.
- Run without a model key. With no key the manager stays dormant and records a
  visibly paused run instead of silently doing nothing.
- Install itself. `tempo-agent install` writes a LaunchAgent and loads it; the
  app only offers a **Run now** button once the job is already loaded.

## Build and install

The agent build uses Vite from `../Tempo`. Install both packages from the repo root:

```bash
(cd Tempo && npm ci)
(cd tempo-agent && npm ci)
(cd tempo-agent && npm run build)
```

Choose a sync folder in Tempo → Settings → Sync. The agent reads the same
folder from `~/.config/tempo/agent.json` (the app writes it the first time you
open Manager) or from `TEMPO_FOLDER` in the env file.

Create the env file and lock it down:

```bash
mkdir -p ~/.config/tempo
cp tempo-agent/agent.env.example ~/.config/tempo/agent.env
chmod 600 ~/.config/tempo/agent.env
$EDITOR ~/.config/tempo/agent.env
```

At minimum set:

```dotenv
TEMPO_AI_BASE_URL=https://api.example.com/v1
TEMPO_AI_MODEL=
TEMPO_AI_API_KEY=
```

The key can live in the Keychain instead:

```bash
security add-generic-password -s tempo-agent -a ai -w 'sk-…'
```

Then install the LaunchAgent once:

```bash
node tempo-agent/dist/cli.js install
```

This writes `~/Library/LaunchAgents/com.atsurao.tempo.manager.plist` (mode
0600), loads it with `launchctl bootstrap`, and logs to
`~/Library/Logs/tempo-manager.out.log` and `.err.log`. To remove it:

```bash
node tempo-agent/dist/cli.js uninstall
```

`install` is the only system-level step, and it is deliberately manual.

## Commands

```bash
node tempo-agent/dist/cli.js status
node tempo-agent/dist/cli.js config
node tempo-agent/dist/cli.js run --trigger morning
node tempo-agent/dist/cli.js run --trigger mail_poll
node tempo-agent/dist/cli.js quick-add --text "lunch with sam thursday 1pm for 90"
node tempo-agent/dist/cli.js ask --text "when am I free for 90 minutes this week"
node tempo-agent/dist/cli.js undo --id p_…
node tempo-agent/dist/cli.js install
node tempo-agent/dist/cli.js uninstall
node tempo-agent/dist/cli.js info
```

`run --trigger scheduled` is what launchd calls. The agent decides which of
the three scheduled jobs an invocation is: the first run after 05:00 is the
morning sweep, the first after 17:00 the evening one, and everything else is a
mail poll. It never runs a queue of missed runs; one catch-up after wake is
enough.

A lock at `~/Library/Application Support/Tempo/agent.lock` makes a second
invocation exit immediately. A lock older than two hours is treated as stale.

## Settings

The app writes `~/.config/tempo/agent.json`. It contains no secrets. The agent
also reads environment variables, so either place works.

| Setting | Default | Meaning |
| --- | --- | --- |
| `TEMPO_FOLDER` | none | The shared sync folder. Required. |
| `TEMPO_AI_BASE_URL` | none | Any OpenAI-compatible base URL. |
| `TEMPO_AI_MODEL` | none | Model name. |
| `TEMPO_AI_API_KEY` | none | Key; env file or Keychain. |
| `TEMPO_DAILY_TOKEN_BUDGET` | 150000 | Tokens per day for runs. |
| `TEMPO_ASK_DAILY_BUDGET` | 30000 | Separate cap for questions. |
| `TEMPO_MAX_WRITES_PER_RUN` | 10 | Write cap. |
| `TEMPO_QUIET_HOURS` | 22:00-08:00 | No banners in this window; runs still record. |
| `TEMPO_LEARNING_MODE` | on | Reversible changes apply immediately and can be undone, instead of asking first. |
| `TEMPO_WATCH_LABELS` | none | Comma list of Gmail labels. Empty means no mail is read. |
| `TEMPO_IMAP_HOST` / `PORT` | imap.gmail.com / 993 | IMAP over TLS. |
| `TEMPO_IMAP_USER` / `PASSWORD` | none | A Gmail address and a 16-character app password. |
| `TEMPO_EMAIL_ENABLED` | 0 | Turns polling on when labels and a password are present. |
| `TEMPO_ALLOWLISTED_SENDERS` | none | Senders whose mail may earn auto-archive. |

### Email

Email is **off** until you set a user, an app password, `TEMPO_EMAIL_ENABLED=1`
and at least one label. Personal `@gmail.com` accounts support app passwords
with 2-Step Verification; Workspace accounts usually require OAuth and are not
supported by this build.

Gmail shows labels as IMAP folders. Only those folders are opened. A first poll
of a folder records its current UIDs and does nothing else; later polls propose
from new mail only. `UIDVALIDITY` changes are treated as a fresh baseline, not
as new mail. The ledger remembers every message id it has seen, so a message is
never proposed twice.

Learning mode applies eligible reversible changes for the first 21 days after
its first run, then the graduated trust levels decide. Turning it off in
Settings ends the window immediately.

Tier 1 proposes events, tasks and questions from explicit text. Tier 2 only
proposes label/archive; label changes always ask. Archive can apply itself only
when the sender is allowlisted **and** that action class has earned trust, and
even then it waits for the next mail poll to touch the mailbox.

## Disable, reset and rotate

- **Pause everything:** Manager → Settings → Paused, or set `"paused": true` in
  `agent.json`. Every run exits before the model, and a pause made mid-run is
  checked again before each write.
- **Turn off email:** clear the watched labels (or set `TEMPO_EMAIL_ENABLED=0`).
- **Reset trust:** each row in Manager → What it knows → Trust has three
  settings: Always ask, Auto, Never. `Never` is permanent until changed there.
- **Forget a preference:** What it knows → Forget. Its evidence links are
  cleared so old edits cannot derive it again.
- **Rotate the model key:** replace the Keychain item
  (`security delete-generic-password -s tempo-agent -a ai`, then add the new
  one) or edit the env file. No restart is needed; each run reads it.
- **Rotate the mail password:** create a new Google app password, update
  `TEMPO_IMAP_PASSWORD`, revoke the old one in your Google account.
- **Undo a manager change:** Activity → Undo within seven days, unless you
  corrected that item afterward; a correction is training evidence, so the
  original undo is no longer offered. Email undos are carried out on the next
  mail poll.

## Privacy

The folder is the only store; sync is whatever service you already chose.
There is no telemetry and no third-party proxy. Mail is label-scoped by
construction, snippets are capped, and full bodies are never fetched. The key
and app password are never written to `agent.json`, the app bundle, or the
repo.

## Troubleshooting

- `status` says `configured: false`: the base URL, model or key is missing.
  `config` prints the exact paths being read.
- `status` says `loaded: false`: run `install` once, then check
  `launchctl print gui/$(id -u)/com.atsurao.tempo.manager`.
- Quick add says the agent build was not found: run `npm run build` in
  `tempo-agent`, or set `TEMPO_AGENT_CLI` to the absolute `dist/cli.js` for a
  packaged app.
- Quick add says Node.js was not found: install Node 20 or newer, or set
  `TEMPO_NODE` to the full path of the `node` executable. The app checks the
  usual Homebrew, nvm, fnm, Volta, mise and asdf locations itself, because a
  GUI app does not inherit the terminal's PATH.
- Mail poll fails with an authentication error: Gmail requires an app password,
  not the account password; Workspace accounts may disable basic auth entirely.
- A label proposal never executes: the label must already exist as a Gmail
  folder. The agent never creates mail folders.
- The journal is missing a batch: the agent refuses rather than leaving a gap.
  Delete `devices/tempo-agent` in the sync folder and run again; its local
  cache is reconstructible.
