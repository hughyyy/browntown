# Dispatch W0 — Foundations and cross-stream contracts

Read `prompts/context-block.md` first. Then read `docs/00-decisions.md`,
`docs/02-architecture.md` (especially §2–§5) and `CONTEXT.md`. This prompt builds the
skeleton six parallel streams will fill; it must contain no feature logic.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~180k input / 45k output, 2–4 h
- Why this tier: cross-cutting contracts every other stream imports; a wrong shape here is
  copied six times
- Outputs: the repo tree, plus `prompts/reports/w0.md`

## Target

Create the runnable foundation of BrownTown at `/mnt/vmshare/04-web-ui/browntown`:
dependency manifest, TypeScript/build setup, database schema, shared types and WS protocol,
Fastify app factory, config, health, the two cross-cutting runtime modules (image storage,
realtime hub), a Vue shell with theme switching, and the deploy files. Every feature is a
stub with a named owner.

**You own every path except** the area directories listed under "Ownership map" — you create
their stub file only.

## Ownership map (fixed; downstream streams rely on it)

| Path | Downstream owner |
|------|------------------|
| `src/server/plugins/auth.ts`, `src/server/auth/**`, `src/server/users/**`, `src/server/sessions/**`, `src/server/cli/**` | AUTH |
| `src/server/plugins/conversations.ts`, `src/server/conversations/**`, `src/server/messages/**`, `src/server/search/**` | CHAT-SERVER |
| `src/server/plugins/realtime.ts`, `src/server/realtime/**` (except `hub.ts`) | REALTIME |
| `src/server/plugins/media.ts`, `src/server/plugins/gifs.ts`, `src/server/media/**` (except `storage.ts`), `src/server/gifs/**` | MEDIA |
| `workers/stt/**` | STT |
| `src/client/**` except `src/client/chat/**` | SHELL |
| `src/client/chat/**` | CHAT-UI |

You write `src/server/media/storage.ts` and `src/server/realtime/hub.ts` as working
implementations: they are contracts, not stubs. You create one stub file per plugin under
`src/server/plugins/`, each a valid Fastify plugin that registers nothing and carries a
header naming its owner and the FRs it will implement. `src/server/app.ts` imports and
registers all of them up front, so no downstream stream ever edits `app.ts`.

## Change

1. **`package.json`** — `"type": "module"`, `engines.node >= 24`, scripts:
   `dev:server` (tsx watch), `dev:client` (vite), `build:client`, `build:server`
   (esbuild bundle, `--packages=external`, outfile `dist/server/index.js`), `build`
   (both), `start`, `typecheck` (tsc server + vue-tsc client), `test`
   (`node --import tsx --test test/**/*.test.ts`), `admin:create`.
   Dependencies exactly: `fastify`, `@fastify/cookie`, `@fastify/multipart`,
   `@fastify/static`, `@fastify/websocket`, `@fastify/helmet`, `@fastify/rate-limit`,
   `better-sqlite3`, `zod`, `argon2`, `sharp`, `file-type`, `vue`, `vue-router`,
   `vuedemonde@0.2.1`. Dev: `typescript`, `tsx`, `esbuild`, `vite`,
   `@vitejs/plugin-vue`, `vue-tsc`, `@types/node`, `@types/better-sqlite3`,
   `@types/ws`. Run `npm install` and keep the lockfile. No other dependency.
2. **`db/migrations/001_init.sql`** — the schema in `docs/02-architecture.md` §3, exactly:
   every table, `CHECK` constraints on enum columns, foreign keys with the stated cascade
   behaviour, indices on `messages(conversation_id, id)`, `conversation_members(user_id)`,
   `message_mentions(user_id)`, `sessions(token_hash)`, `attachments(message_id)`, and
   `CREATE VIRTUAL TABLE messages_fts USING fts5(body, message_id UNINDEXED,
   tokenize='porter unicode61')`. Timestamps are integer epoch ms.
3. **`src/server/db.ts`** — open a database, set `journal_mode=WAL`,
   `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`; run pending migrations in
   one transaction tracked by `PRAGMA user_version`; export typed `get/all/run/transaction`
   helpers. Works on a fresh file and on an already-migrated file.
4. **`src/server/config.ts`** — zod-validated env: `PORT` (default 3000),
   `DATABASE_PATH` (default `data/browntown.db`), `MEDIA_DIR` (default `data/media`),
   `SESSION_SECRET` (≥32 chars, required in production), `PUBLIC_ORIGIN`, `LOG_LEVEL`,
   `KLIPY_API_KEY` (optional). Fail fast with a readable message.
5. **`src/server/app.ts`** — `buildApp(config, deps)` returning a Fastify instance:
   `@fastify/cookie`, `@fastify/multipart` (25 MB cap), `@fastify/websocket`,
   `@fastify/helmet`, `@fastify/rate-limit` registered but disabled globally,
   `@fastify/static` serving `dist/client` with SPA fallback in production, error handler
   producing `{error: {code, message}}`, and every plugin under `src/server/plugins/`
   registered with its `/api` prefix.
6. **`src/server/index.ts`** — start from config, graceful shutdown on SIGTERM/SIGINT,
   structured pino output to stdout.
7. **`src/server/health/routes.ts`** — `GET /healthz` → `{ok: true, db: "ok", version}`
   with a real `SELECT 1`; 503 when the DB check fails.
8. **`src/server/media/storage.ts`** — the image storage contract:
   `putImage(buffer, kind: 'avatar'|'photo'|'gif')` → `{key, mime, bytes, width, height,
   thumbKey}` using `sharp` (strip EXIF, re-encode WebP, longest side 2048, thumbnail
   320 px, avatar 256 px), `openMedia(key)` → readable stream + mime, and the
   `data/media/<yyyymm>/<uuid>.<ext>` layout. Reject non-image input. No routes here.
9. **`src/server/realtime/hub.ts`** — a `Hub` with `register(socket, {userId, sessionId})`,
   `unregister(socket)`, `broadcast(conversationId, frame)` and `toUser(userId, frame)`,
   taking an injected `isMember(conversationId, userId): boolean` and `isActiveSession
   (sessionId): boolean`; sends JSON frames; drops sockets whose session is revoked. Unit
   tested with fake sockets. No WS route here.
10. **`src/shared/types.ts`** — domain and DTO types for `CONTEXT.md` (User, PublicUser,
    Presence, Conversation, ConversationKind, Membership, Message, Attachment, AttachmentKind,
    Transcription, TranscriptionStatus, Reaction, SessionInfo, TranscriptMode, ThemeMode).
11. **`src/shared/protocol.ts`** — the `ServerFrame` / `ClientFrame` discriminated unions
    exactly as `docs/02-architecture.md` §5, including `session.revoked`; plus a zod schema
    per frame and a `parseClientFrame` helper. Downstream streams must not edit these two
    files; anything missing goes in their own module and the report.
12. **`src/client/`** — Vue 3 + Vite shell: `main.ts`, `App.vue`, `router.ts` with
    `/login`, `/`, `/settings` routes pointing at stub pages you write
    (`pages/LoginPage.vue`, `pages/ChatPage.vue`, `pages/SettingsPage.vue`),
    `theme/useTheme.ts` using `vuedemonde`'s `THEME_IDS` / `THEME_LABELS` /
    `themeAccent()`, setting `document.documentElement.dataset.theme`, six light/dark pairs
    chosen and listed in the report, `theme/mode.ts` for `light|dark|system`, and
    `styles/base.css`. Import `vuedemonde/theme.css`. `vite.config.ts` builds to
    `dist/client` and proxies `/api` and `/ws` to `http://127.0.0.1:3000` in dev.
    No chat logic.
13. **Deploy files** — `Dockerfile` (multi-stage `node:24-bookworm-slim`, `ffmpeg`
    installed in the runtime stage, `npm ci`, build, non-root `node` user, `CMD node
    dist/server/index.js`), `.dockerignore`, `.env.example` (the keys in item 4 plus
    `GIT_SHA`), `deploy/compose.yaml` (service `app`, image `browntown-app:${GIT_SHA:-dev}`,
    `env_file: .env`, volume `./data:/app/data`, external network `suite-edge` with alias
    `browntown-app`, healthcheck hitting `/healthz` with `node -e fetch`, restart
    `unless-stopped`, json-file logging 10m×3), `deploy/deploy.sh` (bash strict mode,
    refuse a dirty tree, tag with `git rev-parse --short HEAD`, `docker compose build` then
    `up -d`, print `compose ps`), and `deploy/traefik/browntown.yml` modelled on the host's
    `ttb.yml` (Cloudflare IP allowlist, security headers, `Host(
    \`browntown.timetobrown.men\`)`, service `http://browntown-app:3000`, `tls: {}`).
14. **`test/foundations/`** — node:test files: migration is idempotent and enables WAL;
    `/healthz` returns 200 and 503 via `app.inject`; `putImage` round-trips a generated PNG
    and strips EXIF; hub broadcasts only to members and drops revoked sessions.
15. **`README.md`** — replace the "Running" section with real commands (install, dev,
    build, test, admin bootstrap placeholder).

## Constraints

- No auth, message, conversation, upload, GIF, search or STT logic. Stubs only.
- Do not create `src/client/chat/**`; CHAT-UI owns it.
- Do not run `npm run build` more than the acceptance needs; do not start Docker builds.
- No git commands. No host/Cloudflare actions.
- Keep the code boring: no abstraction beyond the contracts above, no `any` in exports.

## Acceptance

Run and report the actual output of:

1. `npm run typecheck` — clean.
2. `npm test` — all green.
3. `npm run build` — emits `dist/client/index.html` and `dist/server/index.js`.
4. `PORT=3100 DATABASE_PATH=/tmp/bt-w0.db SESSION_SECRET=$(openssl rand -hex 32) node
   dist/server/index.js` then `curl -s localhost:3100/healthz` returns
   `{"ok":true,...}`, and `curl -s -o /dev/null -w '%{http_code}' localhost:3100/`
   returns 200. Stop the process.
5. `docker compose -f deploy/compose.yaml config -q` — valid (no build).

Write `prompts/reports/w0.md`: files created, the six theme pairs, the exact plugin stub
list with owners, the storage and hub API signatures, what you could not verify, and
anything a downstream stream must know. Then stop; the orchestrator commits.
