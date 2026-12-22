# gov-actions report — feat/actions

## Landed
- `src/server/actions/service.ts`: `listActions`, `listEnabledActions`, `updateAction` (validates label/description/defaultCost/enabled, writes `admin_audit` row `action.update` target `action:<kind>`, emits `action.updated`), `proposeAction`, `listProposals`, `getProposal`, `sweepProposals`.
- `proposeAction`: group membership checked (non-member 404, non-group 400 `not_group`), action existence/enabled (`action_not_found` 404, `action_disabled` 400), descriptor validation (users/conversations exist, text max trimmed code points, positive number/max bound, media row kind image, voice/text string, defaults filled, unknown keys refused), question = label + parameter summary truncated to 200. Charges only `action_propose` for `default_cost`; creates yes/no poll via `createPoll(..., charge:false)` so no `poll_create` charge; inserts open `action_proposals` with `poll_id`; emits `action.proposed`; `createPoll` broadcasts `poll.updated`.
- `sweepProposals(db, hub, now?, logger?)`: closes due polls via `closeExpired`, then resolves open proposals whose poll is closed. Pass requires ≥3 votes cast and yes > no. Pass applies `applyEffect` (with `proposerId` and `proposalId` passed through) and marks `applied` + `executed_at` in one transaction; a throw rolls back the effect, marks `apply_failed` with the error message + `executed_at`. Non-pass marks `cancelled`. Emits `action.applied` / `action.apply_failed`; idempotent (only open rows transition); nothing auto-undone.
- `src/server/polls/service.ts`: exported `CreatePollInput`, added optional `charge?: boolean` (default true); action path passes `false`.
- `src/server/plugins/actions.ts` default export: routes `GET /api/admin/actions`, `PATCH /api/admin/actions/:id` (admin), `GET /api/actions` (user), `POST /api/conversations/:id/actions` → 201 `{proposal, poll}`, `GET /api/conversations/:id/proposals` → `{proposals}`, `GET /api/proposals/:id` → `{proposal, poll}`. 30 s sweep interval, unref'd, cleared on close; `originGuard` + session guards.
- Admin UI: `src/client/admin/AdminActionsPage.vue` inline-edit catalogue (kind, label, description, default cost, enabled) using `listAdminActions`/`updateAdminAction` in `api.ts`; route `/admin/actions` (`admin-actions`) and `AdminLayout` nav entry `Actions`.
- Tests: `test/actions/{helpers,catalogue,proposals,sweep}.test.ts`; helper registers `actionsPlugin` explicitly with `/api`.

## Stubbed
- None.

## Downstream notes
- Orchestrator: register `actionsPlugin` default export from `src/server/plugins/actions.ts` with prefix `/api` in `src/server/app.ts` (buildApp registers every other plugin; tests register only this one explicitly).
- Route response shapes: catalogue endpoints return `{actions}` / `{action}`; proposal creation returns `{proposal, poll}`; proposal detail returns `{proposal, poll}` (`poll` nullable if deleted).
- Audit: `action.update` detail stores before/after JSON (no secrets). Events: `action.updated`, `action.proposed`, `action.applied`, `action.apply_failed` (identifiers only; failed also includes error message).
- No changes made to `src/server/app.ts`, `src/shared/**`, `package.json`, migration `011_governance.sql`, or `src/server/tokens/ledger.ts`.

## Verification (2026-12-22)
`npx tsc -p tsconfig.server.json --noEmit` → exit 0, no output.
`node --import tsx --test test/actions/*.test.ts` → 8 tests, 8 pass, 0 fail:
- catalogue lists parsed descriptors and guards admin routes
- admin update validates, audits, emits action.updated and toggles the member catalogue
- proposal creation charges once, broadcasts the poll and serves membership-checked reads
- proposal validation refuses unknown/disabled actions and bad parameters without charging
- proposeAction emits action.proposed and poll.created and accepts now
- pass rule: quorum 3, strict Yes majority, tie and short votes cancel
- passed proposal applies its effect once, records executed_at and emits events
- failed effect records apply_failed with the error and nothing is undone
`npx vue-tsc -p tsconfig.client.json --noEmit` → exit 0, no output.
`npm run build:client` → exit 0: 352 modules transformed; `✓ built in 5.09s`; emits `dist/client/index.html` (1.45 kB), `assets/index-CbVSfNmQ.css` (135.40 kB), `assets/index-DREB2VG6.js` (516.55 kB). Only existing Rollup zod comment and >500 kB chunk warnings.
Additional regression run: `node --import tsx --test test/polls/*.test.ts test/surfaces/effects.test.ts` → 13 pass, 0 fail.
