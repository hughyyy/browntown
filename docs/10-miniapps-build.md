# 10 — Mini-apps build contract (wave 1: framework, wave 2: trial games)

Foundation already on `main` (do not edit): `db/migrations/012_miniapps.sql` (all tables +
rebuilt `token_ledger` with `game_stake`/`game_payout`/`game_refund` + `game_daily_stake_cap`),
`src/server/tokens/ledger.ts` reasons, shared types (`MiniAppManifest`, `MiniAppView`,
`GameSessionView`, `GamePlayerView`, `GameActionView`, `GamePayout`) and the
`miniapp.session.updated` frame in `src/shared/protocol.ts`, event names `miniapp.*` in
`src/server/observability/events.ts`, dependency `fflate` for zip reading.

Authoritative behaviour: `docs/09-miniapps.md` + its §14 addendum (wins over earlier text).
This file fixes **paths, exports and shapes** so streams merge cleanly.

## Stream A — server (`feat/miniapps-server`, `bt-mini-server`)

Own: `src/server/miniapps/**`, `src/server/plugins/miniapps.ts`, `test/miniapps/**`.

- `plugins/miniapps.ts` default-exports a `FastifyPluginAsync` registered by the orchestrator
  with **no prefix** (it declares `/api/miniapps…`, `/api/admin/miniapps…`, `/miniapps/:id/*`).
- `miniapps/manifest.ts`: `parseManifest(value): MiniAppManifest` (zod strict; id
  `^[a-z0-9][a-z0-9-]{1,31}$`; name ≤40; version semver-ish; entry relative no `..`; players
  1..10 min≤max; permissions subset; maxStake int 1..50 default 20; maxPayout int 0..100000
  default 0).
- `miniapps/store.ts`: zip install from a Buffer with `fflate.unzipSync` — limits ≤2 MB
  uncompressed, ≤50 files, extension allowlist `.html .js .mjs .css .json .svg .png .jpg
  .webp .woff2 .txt`, reject absolute/`..` paths and symlinks (zip entries with unix mode
  symlink). Extract to `<uploads>/<id>/`. Builtin dir: `process.env.MINIAPPS_DIR` or the
  repo `miniapps/` (resolve both `../../../miniapps` and `../../miniapps` from import.meta.url
  so src and dist work). Upload dir: `process.env.MINIAPPS_UPLOAD_DIR` or
  `join(dirname(app.config.mediaDir), "miniapps")`.
- `miniapps/service.ts`: `listApps(viewer, conversationId?)`, `installUploaded(buffer, adminId)`,
  `updateApp`, `deleteApp`, `openSession(userId, appId, conversationId)`,
  `listSessions(viewer, conversationId)`, `getSession(viewer, sessionId)`,
  `joinSession`, `stake`, `setState`, `setPrivateState`, `appendAction`, `settle`, `cancel`,
  `sweepAbandoned(now)`, `storageGet`, `storageSet`.
- `miniapps/loader.ts`: on ready upsert every `miniapps/*/manifest.json` as `builtin=1,
  enabled=1`; a broken manifest logs `miniapp.installed` at error level and is skipped.
- Rules (all from docs/09 §14): sessions belong to a conversation and the opener joins
  automatically (owner is player #1); join while open and below `players.max`; opening
  requires the app enabled (and if `miniapp_channels` rows exist, the conversation listed);
  at most 5 open sessions per app per conversation; `stake` adds to the player's total
  (≤ `maxStake`, daily `game_daily_stake_cap` via `game_stakes` sums in the UTC day, ledger
  `game_stake`); `state` ≤4 KB JSON owner/staked player only; `state.private` ≤2 KB joined
  players; `actions` type ≤32 chars, payload ≤2 KB, joined players, 10 per 5 s per user per
  session, `seq` increments atomically (`game_actions`), mirror `action_seq` on the session;
  `settle` owner only, one shot, payees in `game_players`, integer amounts ≥0, total ≤
  (`maxPayout` if >0, else pot), ledger `game_payout` each, `minted = max(0, paid - pot)`,
  status `settled`; `cancel` owner or admin → refunds `game_refund` each staked player;
  sweep every 60 s marks sessions idle >24 h `abandoned` and refunds.
  Every mutation bumps `updated_at` and broadcasts `{t:"miniapp.session.updated",
  conversationId, sessionId, stateVersion, actionSeq}` through `hub.broadcast`.
- Routes: exactly those in docs/09 §14.4 (+ §7 ones that remain: GET /api/miniapps,
  POST /api/miniapps/:id/sessions, GET/POST sessions/:id/join|stake|state|state/private|
  actions|settle|cancel, GET /api/miniapps/:appId/storage, PUT /api/miniapps/:appId/storage,
  static GET /miniapps/:id/*), and admin: GET/POST `/api/admin/miniapps`, PATCH/DELETE
  `/api/admin/miniapps/:id`, GET `/api/admin/miniapps/sessions`, POST
  `/api/admin/miniapps/sessions/:id/cancel`. Admin mutations write `admin_audit` rows
  (`appendAudit` in `src/server/admin/audit.ts`).
- Static serving: content-type by extension, `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, no-cache` for HTML and `private, max-age=300` for assets, and on
  HTML `Content-Security-Policy: default-src 'self' data: blob:; script-src 'self'
  'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src
  'self'; connect-src 'none'; base-uri 'none'; form-action 'none'`. Refuse `..` traversal.
  Serving an app that is disabled returns 404.
- Events: `miniapp.installed`, `miniapp.updated`, `miniapp.session_opened`, `miniapp.joined`,
  `miniapp.staked`, `miniapp.action`, `miniapp.state`, `miniapp.settled` (sessionId, pot,
  paid, minted), `miniapp.cancelled`, `miniapp.settlement_failed`. Never log blobs/payloads.
- Tests (`test/miniapps/**`): manifest validation; zip install rejects oversize/type/traversal
  (build zips with fflate in the test); open/join membership & limits; stake accumulation,
  maxStake, daily cap, insufficient tokens; state & private size caps and authorisation;
  action ordering + rate limit; settle invariants (non-owner, double settle, payout > limit,
  payee not in session, minted amount, correct ledger rows); cancel refunds; abandon sweep
  with injected clock; storage quota; static headers + traversal refusal; builtin loader
  upserts from a temp MINIAPPS_DIR; admin 403 for non-admins. The plugin is registered by
  buildApp in tests (set `MINIAPPS_DIR` to a temp dir when a test must avoid builtins).

## Stream B — client (`feat/miniapps-client`, `bt-mini-client`)

Own: `src/client/chat/**`, `src/client/miniapps/**`. Do not edit `src/client/api.ts`,
`src/client/admin/**` or server code.

- Launcher: an entry in the composer's existing attach/"+" menu (`Composer.vue`) opens a
  small list of enabled apps from `GET /api/miniapps?conversationId=<id>`; choosing one
  calls `POST /api/miniapps/:id/sessions {conversationId}` then opens the session panel.
- "Live now" strip above the composer: `GET /api/miniapps/sessions?conversationId=<id>`;
  each open session shows app name/icon, `players.length/players.max`, pot, Join (when
  needed) and Open. Refresh on conversation change, on `miniapp.session.updated` WS frames
  for that conversation and after own actions.
- Session panel (modal or side panel): iframe
  `src="/miniapps/<appId>/<entry>?session=<sessionId>"` with `sandbox="allow-scripts"`,
  `referrerpolicy="no-referrer"`. Host bridge in `src/client/miniapps/bridge-host.ts`:
  listens to `message` events whose `source === iframe.contentWindow`, parses the v1
  envelope, implements `ctx` (viewer, conversation, members from the store incl. effective
  flair, theme, day, limits.maxStake), `members`, `balance` (GET /api/tokens/user/:id),
  `session` (GET), `stake`, `state`, `state.private`, `action`, `settle`,
  `storage.get`/`storage.set` (the storage endpoints), `close`. Sends `host.ready` when the
  iframe loads, `session.updated` with the fresh session view when the WS frame or a
  mutation arrives. Maps API errors to `{code,message}`. The iframe never sees cookies.
  Any member may open the panel (spectator read-only); controls disappear when the session
  ends.
- Verify: `npx vue-tsc -p tsconfig.client.json --noEmit`, `npm run build:client`.

## Stream C — admin console + dev harness (`feat/miniapps-admin`, `bt-mini-admin`)

Own: `src/client/admin/**`, `miniapps/_dev/**`.

- `AdminMiniAppsPage.vue` (+ `api.ts` calls, types, router, nav entry "Mini-apps"): table
  of apps (name, id, version, builtin badge, enabled toggle, max stake / max payout, storage
  bytes); upload a zip (multipart field `file`) showing manifest errors; per-channel
  restriction editor using `GET /api/admin/conversations` filtered to `kind:'channel'`
  (empty selection = all channels); delete (disabled for builtins); recent sessions table
  (app, status, pot, payouts, minted, when) with a Cancel button for open sessions.
- `miniapps/_dev/harness.html` + `harness.js`: opens a chosen app in a sandboxed iframe with
  a fake host (fake ctx with 3 members, balance 50, session state, in-memory storage,
  buttons to push `session.updated` and to answer `stake`/`settle`), logging every bridge
  call. It is a developer aid, not shipped to users. Mention it in `miniapps/README.md`
  already referenced; no README rewrite needed beyond a one-line pointer.
- Verify: `npx vue-tsc -p tsconfig.client.json --noEmit`, `npm run build:client`.

## Wave 2 — trial games (after wave 1 merges and deploys)

Branches `feat/game-roulette`, `feat/game-liars`, `feat/game-slots`. Own
`miniapps/<id>/**` and `test/miniapps/<id>.test.ts`. No server/client edits — a game is a
static bundle only (manifest.json, index.html, style.css, app.js, game.js, bridge.js copied
from `miniapps/_template/bridge.js`, README.md with rules). Rules and numbers are fixed in
`docs/09-miniapps.md` §14.8 and `FR-72`..`FR-74`. Keep all pure rules in `game.js` (ES
module, no DOM) and cover them with `node --test` unit tests; `app.js` only does DOM and
bridge wiring. Built-ins are picked up automatically by the loader at boot.
