# BrownTown

Self-hosted, lightweight chat for one private group: direct messages, groups and channels
with text, emoji, images, GIFs, voice notes with automatic transcription, agents, admin
console, polls/actions/tokens governance, and a framework for friend-built mini-apps.

**Live:** https://browntown.timetobrown.men (Linode `108781199`, ap-southeast).
**Remote:** github.com/hughyyy/browntown (private). Pushes to `main` auto-deploy on the host
within two minutes (`browntown-deploy.timer` → `bin/deploy-from-main.sh`).
**Tests:** 274 node tests + 6 python STT tests; `scripts/verify.sh` runs types, tests, build
and a booted smoke.

## Where things are

| File | What it holds |
|------|---------------|
| `HANDOVER.md` | Start here: current state, map of the code, deploy/ops, gotchas, next work |
| `docs/00-decisions.md` | Decision log — `D-01` … `D-66` settled; open items `O-39`/`O-42` |
| `docs/01-requirements.md` | Requirements `FR-1` … `FR-71`, `NFR-1` … `NFR-20` (shipped and planned marked) |
| `docs/02-architecture.md` | System shape, data model, REST/WS protocol |
| `docs/03-hosting.md` | The Linode host, Traefik edge, deploy pipeline, backups, probe |
| `docs/04-agents-and-providers.md` | Agent runner, tools, TTS adapter, provider registry |
| `docs/06-governance.md` | Polls, actions, token ledger, pins, flair, channel surfaces |
| `docs/07-governance-api.md` | Governance build contract (wave plan) |
| `docs/08-minigames-and-fun.md` | Fun-feature catalogue and why the mini-app framework looks like it does |
| `docs/09-miniapps.md` | **Mini-app framework specification** (manifest, bridge, server API, escrow, security) |
| `docs/10-miniapps-build.md` | Mini-apps build contract (wave plan) |
| `docs/12-deepfry.md` | **Deep Fry mini-app** spec: reference pipeline, sliders, bulge per-node overrides, framework input/attach additions |
| `docs/11-extensions.md` | **Extension/plugin architecture**: descriptor, registry, admin toggles, dependency warnings |
| `miniapps/README.md` | **Guide for people and agents building a mini-app** |
| `miniapps/_template/` | Starter bundle: manifest, index.html, app.js, bridge.js |
| `CONTEXT.md` | Domain vocabulary — read this before naming anything |
| `prompts/` | Orchestration record: dispatch prompts, worker reports, wave plan |

## Running

Requires Node 24 and npm 11 (the image and host use `node:24-bookworm`).

```bash
npm install
npm run dev:server      # Fastify on http://127.0.0.1:3000 (tsx watch)
npm run dev:client      # Vite on http://127.0.0.1:5173, proxies /api, /media, /ws
npm run typecheck && npm test        # or: bash scripts/verify.sh (adds build + smoke)
npm run build && npm start           # production build; needs SESSION_SECRET in prod
```

Dev needs no secrets; `PORT=3000`, `DATABASE_PATH=data/browntown.db`,
`MEDIA_DIR=data/media` are default and migrations run on start. `.env.example` lists every
variable (`SESSION_SECRET`, `PUBLIC_ORIGIN`, `TOKEN_ENC_KEY`, `KLIPY_API_KEY`, …).

## Deploying

- **Automatic:** commit and push to `main`. The host's `browntown-deploy.timer` fetches the
  commit with a read-only deploy key, resets tracked files only (`deploy/.env` and `data/`
  are never touched), builds both images and restarts the compose stack.
- **Manual fallback:** `bash deploy/push.sh` (rsync without `--delete`, then `deploy/deploy.sh`).
- **First admin:** `node dist/server/create-admin.js --handle <name> --admin` inside the app
  container prints a one-time invite URL. No seeded passwords.
- Health: `/healthz`; probe: `deploy/health-probe.sh`; backups: `deploy/backup-pull.sh`
  (nightly 03:17 user timer on the workstation).

## Placement

`04-web-ui/browntown` per `/mnt/vmshare/LAYOUT.md`: a web app that ships code.
