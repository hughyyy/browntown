# Governance — Surfaces (`feat/surfaces`)

## Landed
- `src/server/surfaces/service.ts` — surface view/topic/background, pins (cost, swap, limit, prune/cascade), flair effective resolution and self-service writes; emits the surfaces event vocabulary plus `token.spend`.
- `src/server/surfaces/effects.ts` — `applyEffect(db, hub, kind, params, now)` for all seven catalogue kinds with `AppError` validation, channel-only checks, media attachment checks (`kind='image'`, proposer or ≤24 h recent), and `sweepExpiredFlairOverrides` (aliases `sweepFlairOverrides`, `sweepExpiredFlair`) deleting expired rows + `flair.restored`.
- `src/server/plugins/surfaces.ts` — default export, prefix `/api`, 10 routes; 30 s flair sweep with `unref()`/`clearInterval` on close; installs an idempotent soft-delete trigger so deleting a message removes its pin immediately.
- `test/surfaces/` — 12 tests across `surface.test.ts`, `pins.test.ts`, `flair.test.ts`, `effects.test.ts`, shared `helpers.ts`.

## Routes (prefix `/api`)
| Method | Path | Auth | Answer |
|---|---|---|---|
| GET | `/conversations/:id/surface` | readable member | `{topic, backgroundUrl}` |
| PATCH | `/conversations/:id/topic` | channel owner/admin | `{topic}` → surface |
| POST | `/conversations/:id/background` | channel owner/admin | multipart image ≤5 MB → surface |
| DELETE | `/conversations/:id/background` | channel owner/admin | surface (idempotent) |
| GET | `/conversations/:id/background` | readable member | bytes, `private, max-age=31536000, immutable`, `nosniff`, inline |
| GET | `/conversations/:id/pins` | readable member | `{pins}` |
| POST | `/messages/:id/pin` | readable member | `{replaceMessageId?}` → `{pins}` |
| DELETE | `/messages/:id/pin` | readable member | `{ok:true}` |
| PATCH | `/me/flair` | user | `{flair}` → `{flair: FlairView}` |
| GET | `/users/:id/flair` | user | `FlairView` |

Errors: `not_found` (non-member/private 404), `not_channel` (400), `forbidden` (403), `invalid_topic`, `invalid_flair`, `pin_limit` (409), `not_pinned` (404), `insufficient_tokens` (409 from ledger), `unsupported_media_type`/`unsupported_image` (415), `payload_too_large` (413).

## Downstream must know
- Plugin is default-exported at `src/server/plugins/surfaces.ts`; register with `{ prefix: "/api" }` in `app.ts`. It installs the `pins_message_soft_delete` trigger on startup for soft deletes (`D-10`); hard-delete cascade is also covered by migration 011's FK.
- `applyEffect` accepts an optional 6th logger/options argument (`{logger, proposerId}`) and reads `proposerId`/`proposedBy`/`proposed_by` from params for old background media; proposals may pass `proposalId`/`byProposal`/`by_proposal` for `flair_overrides.by_proposal`.
- Pins charge `pin`, `pin_swap`, `unpin` ledger rows; a repeat pin is idempotent (no second charge); swap is one `pin_swap` transaction.
- `GET /users/:id/flair` returns `FlairView` directly; `PATCH /me/flair` wraps it in `{flair}` per `docs/07-governance-api.md`.
- Background route serves channels to any active user (`D-03`); private conversation surface/pin reads still answer 404 to non-members.

## Not verified
- Client UI and admin console wiring are separate streams.
- No full-suite run (per workspace rules); targeted server typecheck and `test/surfaces/*.test.ts` pass.
