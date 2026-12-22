# Stream C — admin console + dev harness

## Landed
- `src/client/admin/AdminMiniAppsPage.vue`: installed-apps table (name, id, version,
  built-in badge, On/Off enabled switch, maxStake/maxPayout, storage bytes, channel
  restriction summary), zip upload (multipart `file`) with manifest error display,
  per-channel editor (`GET /api/admin/conversations`, `kind === "channel"`, none = all,
  PATCH `{channelIds}`), delete (disabled for built-ins, confirm dialog), recent sessions
  table (app, status, pot, payouts, minted, when) with Cancel + confirm for open sessions
  (POST `/api/admin/miniapps/sessions/:id/cancel`).
- `src/client/admin/api.ts` + `types.ts`: `AdminMiniApp`, `AdminMiniAppSession`,
  `AdminChannel`; `listAdminMiniApps`, `installAdminMiniApp`, `updateAdminMiniApp`,
  `deleteAdminMiniApp`, `listAdminMiniAppSessions`, `cancelAdminMiniAppSession`,
  `listAdminChannels`. Normalisers accept `{apps}`/`{sessions}`/bare arrays, camelCase and
  snake_case fields, numeric or boolean builtin/enabled, channel ids as numbers/objects/JSON.
- `src/client/admin/AdminLayout.vue`: nav entry "Mini-apps" (`/admin/miniapps`).
- `src/client/router.ts`: `admin-miniapps` child route (touched per target, outside
  admin/** ownership).
- `miniapps/_dev/harness.html` + `harness.js`: query `?app=../_template/index.html` (or
  path input), fake host for v1 bridge: `ctx` with 3 members, balance 50 each, session
  view (players/pot/maxStake/maxPayout/stateVersion/stateBlob/privateBlob/actions/payouts/
  minted), `session`, `members`, `balance`, `stake` (repeatable up to maxStake), `state`,
  `state.private`, `action` (ordered seq), `settle` (owner/limits/minted), storage get/set
  (32 keys, 8 KB), `close`; logs every request/response/event; buttons for
  session.updated, join viewer, reset, auto vs manual Approve/Deny for stake/settle, and
  fail-next-stake/settle toggles.
- `miniapps/README.md`: one-line harness pointer updated.

## Notes / downstream
- Server stream A shapes were not present on this branch; API normalisation is defensive.
  If `GET /api/admin/miniapps/sessions` omits app names the page maps them from the apps
  list by `appId`.
- **Pre-existing bug outside scope**: `miniapps/_template/bridge.js` defines
  `export function connect()` (not `async`) but uses `await ready;` → SyntaxError; the
  template app stalls at "Loading…" in any host. Owner of `miniapps/_template/**` must
  change it to `export async function connect()`.
- Harness sandbox defaults to `allow-scripts allow-same-origin` because a plain static
  server blocks ES-module apps in a `sandbox="allow-scripts"` iframe (opaque origin needs
  CORS for module fetches). A strict toggle switches to `allow-scripts` only. Harness is a
  dev aid only and not shipped.
- Client smoke: vue-tsc + build passed; browser smoke of the harness ran a classic-script
  probe app through ctx/balance/stake/state/private/action/storage/settle, verified
  minted=5, settled status, session.updated broadcasts, manual Approve/Deny, fail toggle
  path, viewer join, and Push session.updated. The admin page itself was typechecked and
  built; it was not exercised against a live server (Stream A endpoints absent here).

## Verification outputs
```
$ npx vue-tsc -p tsconfig.client.json --noEmit
vue-tsc exit=0

$ npm run build:client
vite v7.3.8 building client environment for production...
✓ 355 modules transformed.
rendering chunks...
computing gzip size...
dist/client/index.html                   1.45 kB │ gzip:   0.66 kB
dist/client/assets/index-BwGwmVv1.css  141.31 kB │ gzip:  21.49 kB
dist/client/assets/index--vs_zMgz.js   533.48 kB │ gzip: 169.84 kB
(!) Some chunks are larger than 500 kB after minification. Consider:
- Using dynamic import() to code-split the application
- Use build.rollupOptions.output.manualChunks to improve chunking: https://rollupjs.org/configuration-options/#output-manualchunks
- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
✓ built in 4.93s
build exit=0
```
