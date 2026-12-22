# gov-client-admin — Governance settings page

Branch `feat/client-admin`. Commits: feature commit, then this report.

## Landed

- `src/client/admin/api.ts`
  - `getGovernanceSettings(): Promise<Record<string, number>>` — `GET /api/admin/governance/settings`.
  - `updateGovernanceSetting(key, value): Promise<Record<string, number>>` — `PATCH /api/admin/governance/settings` with `{key, value}`, returns the response's `settings` map.
  - Parser accepts `{settings: {...}}` (contract) or a flat settings object, keeps finite numeric entries, throws a readable error if the response is malformed.
- `src/client/admin/AdminGovernancePage.vue` (new)
  - Lists the six settings in order: `daily_grant`, `poll_create_cost`, `agent_invoke_cost`, `pin_cost`, `unpin_cost`, `pin_swap_cost`, each with label, description, numeric input (`type=number`, `min=0`, `step=1`) and per-row Save.
  - Client validation requires a non-negative safe integer; invalid input shows an inline `role="alert"` error without calling the API. Editing clears that row's stale error/notice.
  - Successful save adopts the server-returned value and shows an inline `Saved.` status; API failures show the server message inline via `adminErrorMessage`. Refresh rewinds rows to server state.
  - Input uses explicit `:value`/`@input` instead of `v-model`: Vue casts `v-model` on `type=number` to number, which crashed `row.value.trim()` and unmounted the page during smoke.
- `src/client/admin/AdminLayout.vue` — nav entry `Governance` (`/admin/governance`) after Functions.
- `src/client/router.ts` — child route `governance`, name `admin-governance`, inherits admin guard.

## Stubbed

None. `FR-62` (admin-editable token prices and daily grant); also supports `FR-60` price data being editable in the console.

## Downstream notes

- Server routes `GET`/`PATCH /api/admin/governance/settings` are owned by the tokens stream (`src/server/plugins/tokens.ts`); not present on this branch. The page expects `{settings: Record<string, number>}` on both.
- PATCH response should carry the full `settings` map; if a key is absent the page falls back to the submitted value and marks it saved.
- `src/client/router.ts` was edited only to add the route, as the prompt required; everything else stays under `src/client/admin/**`.
- `node_modules` is a pre-existing untracked symlink in the worktree; not staged.

## Verification

- `npx vue-tsc -p tsconfig.client.json --noEmit` — passed.
- `npm run build:client` — passed.
- Headless Chromium smoke against the built `dist/client` with a throwaway mock API: nav link renders; six rows load server values; `-1` and `1.5` show inline validation error with no PATCH; saving `daily_grant = 12` sends PATCH and shows `Saved.`; mock 400 on `pin_cost = 999` shows inline server error and keeps the input; Refresh restores server state. Screenshot checked for layout.
- Not verified against the real server route or real session/auth flow (route not on this branch). No permanent test added; the page is UI covered by typecheck/build/smoke.
