# BrownTown — orchestration plan and status (2026-12-14)

Kept current by the orchestrator. Facts marked with the worker report that owns them.

## Waves

| Wave | Scope | State |
|------|-------|-------|
| W0 | Foundations: app factory, schema, media store, hub, client shell, deploy files | done, committed `5d5259d` |
| W1 | AUTH, CHAT-SERVER, REALTIME, MEDIA, STT, SHELL | done, gate green |
| W1+ | Follow-ups: targeted invites (AUTH), avatars (CHAT-SERVER), thumbs/rebinding/guard (MEDIA), presence over REST (REALTIME) | done except targeted invites |
| W2 | CHAT-UI (`src/client/chat/**`) | running |
| W3 | Integration commit, docs, deploy to the Linode, end-to-end smoke with a real browser | blocked on W2 + owner DNS steps |

## Verified so far

- `scripts/verify.sh` → typecheck, 139 node tests, python 6, build, boot, `/healthz`, SPA 200.
  Last full run: **PASS** (before the invite fix and CHAT-UI).
- Admin CLI: creates an account, prints a single-use invite URL, exits 1 on duplicates.
- Media: 36 tests, real PNG upload → WebP, range, 404 for outsiders and deleted messages.
- STT: 6 tests; real 2 s clip → `"He hoped there would be stew for"`; 0.56 s wall per audio
  second on 4 threads (10 s clip, `small` int8), so a 30 s note lands in ~6–12 s.
- Realtime: 10 tests, real socket transcript, presence `away` now readable over REST.
- AUTH: 51 tests, httpOnly `SameSite=Lax` cookie, origin guard, session revoke.
- Chat: 22 tests, FTS over messages + transcripts, soft delete invisible everywhere.

## Open decisions (owner)

1. ~~Klipy integration~~ — **decided by owner 2026-12-14**: search runs in the browser,
   public key from `GET /api/config`, server proxy deleted (`D-27`).
2. **Group avatars** — routes exist; the UI does not expose them yet. Deferred to W3 unless
   the owner asks.
3. **HEIC** — refused by this sharp build; iOS converts on upload. Amended in FR-17.

## Owner actions before deploy (Cloudflare dashboard)

1. `browntown.timetobrown.men` → A `172.105.177.160` + AAAA
   `2400:8907::2000:4cff:fe94:853b`, proxied.
2. Cloudflare → SSL/TLS → Origin Server → create an Origin Certificate for that host,
   install at `dynamic/certs/browntown.{pem,key}` on the host.
3. Confirm the zone's SSL mode is Full (strict).

## Deploy runbook (W3)

1. `git clone` the repo to `/opt/browntown` on the host (or rsync + `git init`).
2. `cp deploy/compose.yaml /opt/browntown/compose.yaml`; write `/opt/browntown/.env`
   (`SESSION_SECRET`, `PUBLIC_ORIGIN=https://browntown.timetobrown.men`, `KLIPY_API_KEY`).
3. `bash deploy.sh` → build `browntown-app:<sha>`, `up -d`, healthcheck green.
4. Install `/etc/traefik/dynamic/browntown.yml`; confirm the certificate files exist first.
5. `docker compose exec app node dist/server/create-admin.js --handle bernie --admin` →
   invite URL → set password.
6. Smoke: login, send a DM, upload an image, record a 5 s voice note, wait for the
   transcript, check `/healthz`, restart the container and confirm the data survives.
7. Nightly backup: install the pull script on the workstation (age key, 14 daily + 8 weekly).

## Risks carried into W3

- Klipy terms (above); no live key has been exercised.
- Docker image has never been built here (no docker on this workstation) — first build
  happens on the host.
- Traefik route and Origin cert are untested until the DNS records exist.
- `PUBLIC_ORIGIN` must be set or every non-GET is refused by the origin guard (by design).
- Host runs six other projects on 4 vCPU / 8 GB; the STT worker is the only CPU burst and
  is capped at one job at a time.

## Final CHAT-UI pass (after the current follow-ups land)

1. Use the new `/c/:id` record from SHELL's router instead of the `url.ts` path-capture
   workaround, so deep links and back/forward address the conversation properly.
2. Render `attachment.transcription` from message pages (CHAT-SERVER added it): a fresh
   device must show a finished transcript without waiting for a live `transcription.updated`
   frame; IndexedDB stays a cache, not the source of truth.
3. Re-check the details-pane toggle after the layout change and re-measure button contrast.

## Implementation program (2026-12-14, owner approved "begin")

| Wave | Slices | Workers | Depends on |
|------|--------|---------|------------|
| W1 (running) | FR-42 onboarding · FR-43 handle change (server) · FR-44 notes-to-self · FR-48 recording activity (server+client) | `bt-auth`, `bt-chat-server`, `bt-realtime`, `bt-chatui` | shared contracts already extended (`kind: 'self'`, `recording`/`activity` frames) |
| W2 | FR-43 mention spans and current-handle rendering · FR-45 voice autoplay · FR-52a provider registry, encrypted token store, function map, console shell | chat-server, chatui, auth (admin) | W1 migrations land first (003 self, 004 profile) |
| W3 | FR-52b console screens (users, invites, agents, providers, usage, export, audit, logs) · FR-49 agents as directory targets | auth/admin, chat-server, chatui | W2 registry |
| W4 | FR-50 agents in groups · FR-51 runner, tools (read/search conversation), budgets | chat-server, realtime, chatui | W2 registry, W3 agent records |
| W5 | FR-46 read-aloud · FR-47 voice settings | chatui, auth | W2 registry, W3 console |

Rules per wave: contracts first in `src/shared` or the migration, one writer per directory,
workers do not edit `package.json` or run git, the orchestrator runs the gate once per wave.

## Progress (2026-12-15)

| Wave | Commit(s) | Deployed | Live verification |
|------|-----------|----------|-------------------|
| W1 onboarding/handle/self/recording | `7a7e18e` | yes | needsProfile true→false; cooldown 429; reserved 409; self pinned; activity frame |
| W2 registry + mention spans | `9e7e87e` | yes | masked tokens, function map, span offsets |
| W3 console API + agent identity | `edc2aaa` | yes | audit rows, export without secrets, redacted logs, agent CRUD, directory |
| W4 agent runtime + agents UI | `fdfa6f0` | yes | mention enqueued a run; failed cleanly with `provider_token_missing`; no reply posted |
| W5 read-aloud + autoplay | running | — | — |

Every wave gated with `scripts/verify.sh` before deploy; 212 tests at W4.
