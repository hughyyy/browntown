# Stream A — mini-apps server report (feat/mini-server)

Landed (commits 3cb8eaf, 17975e5, ba77c14):
- `src/server/miniapps/manifest.ts`: strict zod manifest parser (id/name/version/entry/icon/players/permissions, maxStake default 20 max 50, maxPayout default 0 max 100000).
- `src/server/miniapps/store.ts`: fflate two-pass zip validation/extract (≤2 MB uncompressed, ≤50 files, extension allowlist, traversal/absolute/symlink rejection, staged write), upload/builtin dir resolution.
- `src/server/miniapps/loader.ts`: `loadBuiltins` upsert `builtin=1, enabled=1`; broken manifest logs error-level `miniapp.installed` and is skipped.
- `src/server/miniapps/service.ts`: apps, sessions, join, stake (maxStake/pot/daily cap/insufficient), state/private/actions (caps, permissions, seq, 10/5s rate), settle (owner/one-shot/payees/limits/minted/ledger), cancel/refund, abandon sweep, storage quota, admin views/mutations + `admin_audit` rows.
- `src/server/plugins/miniapps.ts`: default FastifyPluginAsync with NO prefix; all §14.4 + remaining §7 routes, admin routes, static `/miniapps/:id/*` (headers/CSP/traversal/disabled=404), 60 s abandon sweep, builtin load on ready, hub broadcasts on mutations.
- Events use `miniapp.*` from `events.ts`; blobs/payloads never logged. Ledger reasons `game_stake`/`game_payout`/`game_refund` used in same transactions.
- Tests in `test/miniapps/**` (27 tests): manifest, zip rejects, builtin loader from `MINIAPPS_DIR`, sessions/limits/restrictions, stake caps/insufficient, state/private isolation, actions ordering+rate, settle invariants+ledger+minted, cancel refunds+admin audit, abandon injected clock, storage quota, static headers/traversal, admin 403.

Stubbed: none.

Downstream notes:
- Orchestrator registers `miniappsPlugin` from `src/server/plugins/miniapps.ts` with no prefix in `app.ts`; test harness registers it explicitly after `buildApp` before `ready()`.
- Tests set `MINIAPPS_DIR` to a temp directory per harness (empty by default) and rely on `MINIAPPS_UPLOAD_DIR` unset so uploads land at `<dirname(MEDIA_DIR)>/miniapps`.
- Admin upload expects multipart field `file`; DELETE returns 204; admin PATCH response `{app}` includes `channelIds`, `storageBytes`, `openSessions`; admin upload response `{app}`; admin cancel response `{session}`.
- Admin cancel audit action is `miniapp.session.cancel` (install/update/delete use `miniapp.install`/`.update`/`.delete`).
- Deleting an app with closed historical sessions removes those session rows (FK has no cascade); open sessions refuse with 409 `session_open`.

Verification (run in `/home/bernie/bt-wt/mini-server`):
```
$ npx tsc -p tsconfig.server.json --noEmit
(exit 0, no output)

$ node --import tsx --test test/miniapps/*.test.ts
✔ stake accumulates up to maxStake, enforces the daily cap and insufficient tokens
✔ settle enforces owner, one shot, payee membership, integer bounds and ledger payouts
✔ settle supports maxPayout minting and refuses payouts above the limit
✔ cancel refunds every stake; owner/admin rules and audit row
✔ abandon sweep uses the injected clock, refunds and broadcasts
✔ admin uploads a valid zip, installed disabled, audited, files extracted
✔ zip install rejects oversize, too many files, bad type, traversal and symlinks
✔ re-upload replaces an uploaded app only while no session is open
✔ admin update toggles enabled and channel allow-list with audit rows
✔ only admins reach the admin mini-app routes (403 for members)
✔ delete is allowed for uploaded apps without sessions and refused for builtins
✔ builtin loader upserts valid apps from MINIAPPS_DIR and logs broken manifests
✔ uploaded app from the admin route can be played end to end
✔ parseManifest accepts a valid manifest and applies maxStake/maxPayout defaults
✔ parseManifest accepts optional description, icon and explicit limits
✔ parseManifest rejects unknown fields
✔ parseManifest rejects invalid ids, names, versions and paths
✔ parseManifest rejects bad player bounds, permissions and limits
✔ open, list, get, join and membership rules enforce limits
✔ disabled apps refuse sessions and are hidden from the launcher
✔ hub broadcast carries session id, stateVersion and actionSeq on mutations
✔ state and private state enforce size caps, permissions and isolation
✔ actions append ordered seq, validate payload, and rate-limit 10 per 5 s
✔ open session rejects a conversation that does not exist
✔ storage round-trip, per-channel isolation, size and 32-key quota
✔ static serving sets headers/CSP, refuses traversal and hides disabled apps
✔ built-in loader picks up apps from MINIAPPS_DIR at boot and serves them
ℹ tests 27
ℹ pass 27
ℹ fail 0
```

Could not verify: browser-side CSP/iframe behaviour (Stream B) and the orchestrator's `app.ts` registration; neither is owned by this stream.
