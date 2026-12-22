# Stream B — mini-app client

Landed on `feat/mini-client` (only `src/client/chat/**`, `src/client/miniapps/**`):

- `src/client/miniapps/api.ts` — REST calls for `GET /api/miniapps?conversationId=`,
  `POST /api/miniapps/:id/sessions`, session list/get/join/stake/state/state.private/actions/
  settle, storage GET/PUT, and `GET /api/tokens/user/:id`.
- `src/client/miniapps/store.ts` — reactive app/session caches, active panel, session-changed
  subscriptions, own-action refresh and WS `miniapp.session.updated` handling.
- `src/client/miniapps/bridge-host.ts` — host bridge v1: `e.source === iframe.contentWindow`
  check, zod envelope/params validation, permission checks (`members`, `stake`, `state`,
  `settle`, `storage`), size caps (state 4 KB, private 2 KB, action type 32 chars/payload
  2 KB, storage key 64 chars/value 8 KB), all ctx/members/balance/session/stake/state/
  state.private/action/settle/storage/close methods, fresh-session `session.updated` after
  WS pokes and own mutations, `host.ready` on load plus short retry loop (top-level-await
  module apps), API `ApiError` → `{code,message}` mapping.
- `src/client/chat/Composer.vue` — attach/"+" menu entry **Mini-apps** with enabled-app list,
  launch → POST session → open panel → strip refresh; rendered **Live now** strip above the
  composer; responsive popover styling.
- `src/client/miniapps/LiveSessionsStrip.vue` — open sessions with app name/icon, players
  n/max, pot, Join (when viewer can join) and Open; refreshes on conversation change, WS
  frames, and own actions.
- `src/client/miniapps/MiniAppPanel.vue` — modal panel with sandboxed iframe
  (`sandbox="allow-scripts"`, `referrerpolicy="no-referrer"`), spectator Join/watch state,
  ended-session banner, theme/member change events, 390 px layout.
- `src/client/chat/ChatRoot.vue`, `Icon.vue`, `store.ts` — panel mount/close on conversation
  change, `apps` icon, `miniapp.session.updated` frame dispatch, account-reset cleanup.

Not stubbed. No server, shared, api.ts or admin files touched.

Verification (run on this branch):
- `npx vue-tsc -p tsconfig.client.json --noEmit` → exit 0, no output.
- `npm run build:client` → exit 0: `362 modules transformed`, built
  `dist/client/index.html` + CSS/JS assets (~5.4 s); only the pre-existing Rollup
  `@__PURE__` comment warnings from zod and >500 kB chunk advisory.
- Throwaway Node/tsx host-bridge smoke runs (not committed): source filtering, malformed
  envelope ignore, `unknown_method`, `forbidden`, `close` callback, storage GET/PUT URL/body
  and `storage_quota` error mapping all behaved as specified.

Not verified / downstream notes:
- Full browser flow (open iframe → ctx → stake → settle over real WS) was not exercised
  because Stream A's `/api/miniapps/**` and `/miniapps/**` routes are not on this branch.
- `vite.config.ts` (not owned) has no `/miniapps` dev proxy; local Vite dev iframe loads
  need that proxy or the built server.
- [I] Verify sandboxed `<script type="module">` delivery in a browser with Stream A: an
  opaque-origin iframe (`sandbox="allow-scripts"`, no `allow-same-origin`) may require
  CORS-compatible headers or classic scripts for module subresources.
