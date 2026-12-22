# BrownTown — handover

Snapshot 2026-12-22. Everything below is verified against the live host unless marked
`[I]` (inference) or `[?]` (unknown).

## 1. What it is

A private, self-hosted chat for one group (≤10 people) replacing a WhatsApp group:
DMs, groups, channels; text/emoji, images, GIFs, voice notes with automatic transcription
and three display modes; QR device pairing; presence, avatars, status, flair; themes;
search; admin console; agents with tools and budgets; read-aloud TTS; governance (polls,
actions, token allowance, pins, channel topic/background, transfers); and a specified
framework for friend-built mini-apps.

| | |
|---|---|
| Live | https://browntown.timetobrown.men (Cloudflare-proxied, Full strict, Origin CA cert valid to 2041) |
| Host | Linode `108781199`, `g6-dedicated-4` (4 vCPU / 8 GB / 160 GB), ap-southeast, Ubuntu 24.04, SSH alias `sichbilden-dev` |
| Repo | https://github.com/hughyyy/browntown (private) — `main` is the source of truth |
| Host checkout | `/opt/browntown` (owned by the deploy user, root-readable docker) |
| Deploy | push `main` → `browntown-deploy.timer` (every 2 min) → `bin/deploy-from-main.sh` fetches with the read-only deploy key, resets tracked files only, runs `deploy/deploy.sh` (sha-tagged images, compose up) |
| Compose | `/opt/browntown/deploy/compose.yaml` — `app` (Node, joins `suite-edge`, alias `browntown-app`) + `stt` (faster-whisper worker, shared `data/`) |
| Data | `/opt/browntown/data` — `browntown.db` (SQLite WAL), `media/`, `backups/`; secrets in `/opt/browntown/deploy/.env` (0600) |
| Edge | existing Traefik on the host reads `/opt/sichbilden/deploy-identity/deploy/edge/dynamic/` (`browntown.yml`, `browntown-tls.yml`, `certs/browntown.{pem,key}`) |
| Backups | workstation timer 03:17 (`systemd --user` `browntown-backup.timer`) runs `deploy/backup-pull.sh` → snapshot + media to `/mnt/vmshare/backups/browntown` (plaintext; `age` not installed) |
| Probe | workstation `browntown-probe.timer` every 5 min runs `deploy/health-probe.sh` (logs only; set `ALERT_WEBHOOK` for alerts) |

## 2. Code map

| Area | Where |
|------|-------|
| Server entry / app factory | `src/server/index.ts`, `src/server/app.ts` (registers every plugin under `/api`) |
| DB + migrations | `src/server/db.ts`, `db/migrations/001…011_*.sql` (forward-only) |
| Auth, sessions, invites, pairing, profiles, handle changes | `src/server/auth/`, `users/`, `sessions/`, `plugins/auth.ts`, `cli/` |
| Conversations, messages, channels, search | `src/server/conversations/`, `messages/`, `search/`, `plugins/conversations.ts` |
| Realtime WS hub, presence, typing, recording | `src/server/realtime/`, `plugins/realtime.ts` |
| Media uploads, transcode, serve, thumbnails | `src/server/media/`, `plugins/media.ts`, `plugins/gifs.ts` (`/api/config` hands the browser the Klipy key) |
| STT worker (Python, faster-whisper small int8) | `workers/stt/` (separate image, shared `data/` volume) |
| Agents: identity, config, runner, tools, budget | `src/server/agents/`, `agents/provider.ts` |
| Provider registry (encrypted tokens), functions map | `src/server/providers/`, `plugins/auth.ts` admin routes |
| TTS (read-aloud) | `src/server/tts/`, `plugins/tts.ts` |
| Governance (tokens ledger, polls, surfaces, actions) | `src/server/tokens/`, `polls/`, `surfaces/`, `actions/`, matching plugins |
| Extensions (decided architecture) | `docs/11-extensions.md` — not implemented yet; registry/loader to be built |
| Observability events + log buffer | `src/server/observability/`, `plugins/observability.ts`, `plugins/client-events.ts`, `admin/log-buffer.ts` |
| Admin API | `src/server/admin/`, `plugins/auth.ts`, `plugins/conversations.ts`, tokens/actions plugins |
| Client (Vue 3 + Vite) | `src/client/` — `chat/`, `admin/`, `layout/`, `theme/`, `pages/`, `api.ts`, `session.ts` |
| Mini-apps | `miniapps/README.md` (guide), `miniapps/_template/`; spec `docs/09-miniapps.md` (not built yet) |
| Deploy | `Dockerfile`, `deploy/compose.yaml`, `deploy/deploy.sh`, `deploy/push.sh`, `bin/deploy-from-main.sh`, `deploy/systemd/`, `deploy/traefik/`, `deploy/backup-pull.sh`, `deploy/health-probe.sh` |
| Gates | `scripts/verify.sh` (typecheck → `npm test` → build → booted `/healthz` smoke) |

## 3. Dev quick start

```bash
cd /mnt/vmshare/04-web-ui/browntown
npm install
npm run dev:server     # :3000
npm run dev:client     # :5173 (proxies /api /media /ws)
bash scripts/verify.sh # full gate before pushing
```

Admin bootstrap on a server: `node dist/server/create-admin.js --handle <name> --admin`
(inside the container: `docker compose -f deploy/compose.yaml exec -T app node …`, or
`npm run admin:create:dev` locally). It prints a one-time invite URL; no seeded passwords.

Registers / config to know: providers (Klipy, xAI, OpenRouter, Hugging Face, Scrappey) are
stored encrypted under `TOKEN_ENC_KEY` and edited in Admin → Providers; the function map
(transcription/agents/tts/gifs/web_search) and governance prices live in the console.

## 4. Gotchas (all learned the hard way)

- **Never `rsync --delete` without excluding `deploy/.env` and `data/`.** `deploy/push.sh`
  now deletes nothing unless `PRUNE=1`; auto-deploy uses `git reset --hard` on tracked
  files only and never `git clean`.
- **Never delete rows from `provider_settings` / `function_settings` as "test cleanup"** —
  they hold the owner's live keys and configuration.
- **Never use the owner's account for browser tests.** Throwaway accounts via the CLI only;
  clean them up (plus their conversations, invites, audit rows).
- **Test harness registers no plugin**: `buildApp` registers every plugin; a test that
  calls `app.register(samePlugin)` fails with `FST_ERR_DUPLICATED_ROUTE`.
- The edge's dynamic directory is `/opt/sichbilden/deploy-identity/deploy/edge/dynamic/`,
  not `/etc/traefik/dynamic` (which exists on the host but is not what the container mounts).
- `better-sqlite3` has no prebuild for this Node ABI: the Docker build stage is
  `node:24-bookworm` (with python/make/g++) and runtime is slim.
- The deploy runs as a systemd unit with no `HOME`: `safe.directory` is passed via
  `GIT_CONFIG_*` in `bin/deploy-from-main.sh`, and the unit sets `HOME=/root`.
- On the host, the app writes as uid 1000; `/opt/browntown/data` must be owned by it.
- `DATABASE_PATH` inside ad-hoc `docker compose exec node -e` scripts is unset (the app
  defaults it): pass `-e DATABASE_PATH=/app/data/browntown.db`.
- The console log view is an in-memory ring of the last 500 lines and clears on deploy;
  full history is in `docker compose logs app`.
- The public `/api/config` intentionally exposes the Klipy key to the browser (`D-27`
  browser-side GIF search per Klipy terms).

## 5. Current state

- 274 node tests + 6 python STT tests, typecheck, build and smoke green at handover.
- Shipped: everything in `docs/01-requirements.md` through `FR-63` (plus `D-01`…`D-66`).
  Verified live: onboarding, handle cooldown, notes-to-self, recording activity, provider
  registry, agent runtime (failure path), TTS entitlement/503, console (users/invites/audit/
  export/logs), governance E2E (grant, transfer, poll, pin/swap/unpin, flair suppression by
  passed action, admin actions/settings, events).
- Not exercised live: xAI TTS render (no key), real agent reply (no OpenRouter key at test
  time), Klipy search from a real browser after the config fix `[?]`, PWA install on a
  phone, Web Push (v2, not built).

## 6. Next work

1. **Mini-app framework and fun batch** — specified in `docs/09-miniapps.md`
   (`FR-64`…`FR-71`, `NFR-19`/`NFR-20`). Open owner picks: `O-39` (first fun batch —
   recommended: coin flip/dice, token drop, prediction bets on polls, emoji rain, temp
   display name) and `O-42` (stake caps 20/app, 50/day/user).
   Suggested waves: (a) built-in fun batch (no framework), (b) framework server — miniapps
   storage/install, static serving headers, sessions, escrow/settle/cancel, sweep for
   abandoned sessions, admin API; (c) client — launcher, session card, sandboxed iframe
   host + bridge, session panel; (d) console Mini-apps page; (e) `_template` wired to the
   real host + `_dev` harness + a reference coin-duel built-in.
2. ~~**Deep Fry app**~~ — **shipped 2026-12-22** (`docs/12-deepfry.md`, `FR-79`…`FR-85`):
   framework (launch input, `attach` bridge, draft preview, composer Deep fry action) +
   `miniapps/deepfry` (local Caman/glfx-equivalent pipeline, JPEG loops, nubs with per-node
   override popup). Live browser flow verified on the host (draft → Deep fry → controls/nub
   override fade 0.35 → Send to chat → composer swap → photo message). Also fixed a
   pre-existing core bug: mini-app iframes were blocked by Helmet's frame/CORP headers
   (`frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, `ACAO *`, `CORP cross-origin`
   on `/miniapps/:id/*`). Open questions O-44…O-48 implemented with their recommendations.
3. **Extension registry** (`docs/11-extensions.md`, `D-68`, `FR-75`…`FR-78`): loader +
   registry + `extensions` table, dependency-aware enable/disable with the console page,
   then declare the existing optional plugins as extensions. From then on every feature is
   an extension (see `AGENTS.md`).
4. Smaller known gaps: Web Push (v2), group-avatar upload in the UI (routes exist), admin
   ledger view, an `age` binary for encrypted workstation backups, an alert webhook for the
   probe.

## 7. How work was orchestrated (pattern to repeat)

1. Design + decisions in `docs/00-decisions.md`; open questions settled with the owner.
2. Contract first on `main` (migration, shared types, pure modules, `docs/0N-…` API doc).
3. Branch + worktree per stream (`git worktree add`), one herdr agent per stream on the
   agreed model; workers commit on their branch, never push/merge or touch `app.ts` /
   shared files / migration.
4. Review each branch (report, its tests, contract spot-checks), fix or send back; merge
   `--no-ff` in dependency order; register plugins in `app.ts`; the full gate once per wave.
5. Push to `main` → auto-deploy; verify end to end against the live host with throwaway
   accounts; clean them up; update CHANGELOG/decisions.
6. Record: `prompts/` holds dispatch prompts, worker reports and the wave plan.
