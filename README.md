# Tempo

A local-first day planner with an optional AI manager.
The app runs on macOS, Windows, Linux, and iPhone. The manager runs on macOS.

## Layout

- `Tempo/` — the Tauri + React app.
- `tempo-agent/` — the background manager. The app imports its source.
- `PLAN.md` — the product plan.

## Install

Both packages are required. The app build imports `tempo-agent` source, and the agent build uses Vite from `Tempo`.

```bash
(cd tempo-agent && npm ci)
(cd Tempo && npm ci)
```

## Run and build

```bash
cd Tempo
npm run dev            # browser at http://127.0.0.1:1420
npm run desktop        # native desktop window
npm run desktop:build  # packaged app
npm test               # tests
```

Build the agent:

```bash
cd tempo-agent
npm run build
```

See `Tempo/README.md` for desktop and iPhone details. See `tempo-agent/README.md` for the manager setup.

## iPhone

```bash
cd Tempo
npm run ios:install -- <device-udid>
```

## Security

Do not commit `.env` files, API keys, signing files, or local data. The root and app `.gitignore` files cover these paths. Report security problems through the private reporting link in `SECURITY.md`.
