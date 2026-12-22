# 07 — Governance build contract (wave plan)

Foundation (already on `main`, do not edit): `db/migrations/011_governance.sql`,
`src/server/tokens/ledger.ts`, shared types in `src/shared/types.ts` (`PollView`,
`TokenBalanceView`, `TokenLedgerEntry`, `FlairView`, `ActionDefinition`,
`ActionProposalView`, `PinnedMessageView`, `ActionParameterSpec`), the `poll.updated`
server frame in `src/shared/protocol.ts`, and the governance event names in
`src/server/observability/events.ts`.

Rules for every stream: work only in your own worktree and branch, commit often with
conventional messages, never merge or push, never edit `src/server/app.ts`,
`src/shared/**`, `package.json`, `db/migrations/011_governance.sql` or `src/server/tokens/ledger.ts`
except through the orchestrator. Export each route plugin as `default` from
`src/server/plugins/<name>.ts` with prefix `/api` — the orchestrator registers it in
`app.ts` at merge time. Tests build the app and register their own plugin explicitly.
Use `emitEvent(logger, "<event>", {fields})` (`src/server/observability/events.ts`) for
the named events; never log tokens, passwords or message bodies.

## Tokens — branch `feat/tokens` (`bt-tokens`)

Owns `src/server/tokens/**`, `src/server/plugins/tokens.ts`, `test/tokens/**`.

| Method | Path | Auth | Answer |
|---|---|---|---|
| GET | `/api/tokens/me` | user | `{balance: TokenBalanceView, history: TokenLedgerEntry[]}` (today, newest first) |
| GET | `/api/tokens/user/:userId` | user | `TokenBalanceView`; 404 unknown |
| POST | `/api/tokens/transfer` | user | `{toUserId, amount}` → `{from: TokenBalanceView, to: TokenBalanceView}`; 400 `invalid_amount`, 409 `transfer_to_self` / `insufficient_tokens` / `recipient_not_person`, 404 `not_found` |
| GET | `/api/admin/governance/settings` | admin | `{settings: Record<string, number>}` |
| PATCH | `/api/admin/governance/settings` | admin | `{key, value}` (integer ≥ 0, key must exist) → `{settings}` + audit row |

Background sweep (every 60 s, started in the plugin, cleared on close) calls
`ensureDailyGrant` for every active user; logs `token.grant` only when a row was actually
inserted. `token.transfer` on transfers.

## Polls — branch `feat/polls` (`bt-polls`)

Owns `src/server/polls/**`, `src/server/plugins/polls.ts`, `test/polls/**`.

`src/server/polls/service.ts` exports:

```ts
createPoll(db, hub, { conversationId, createdBy, kind, choice, question, options?, durationHours?, now? }): PollView
getPoll(db, viewerId, pollId): PollView
listPolls(db, viewerId, conversationId): PollView[]
vote(db, hub, userId, pollId, optionIds: number[]): PollView
addOption(db, hub, userId, pollId, label: string): PollView
closePoll(db, hub, actorId, pollId): PollView
closeExpired(db, hub, now): number
```

Routes (all session-required, membership-checked): `POST /api/conversations/:id/polls`
(`{kind:"yes_no"|"fixed"|"open", choice:"single"|"multiple", question, options?: string[],
durationHours?}` → 201 `{poll}`), `GET /api/conversations/:id/polls` → `{polls}`,
`GET /api/polls/:id` → `{poll}`, `POST /api/polls/:id/votes` (`{optionIds}` → `{poll}`),
`POST /api/polls/:id/options` (`{label}` → `{poll}`, open polls only),
`POST /api/polls/:id/close` → `{poll}`.

Rules: **groups only** (`not_group` 400); default duration 24 h (max 7 days); `yes_no`
creates Yes/No options; `fixed` 2–10 options of ≤80 chars; `open` allows members to add
options until close (case-insensitive duplicate → 409); one vote per member per option,
`single` replaces previous; voting after close → 409 `poll_closed`; close allowed to the
creator or a group owner/site admin; idempotent. Creation charges
`governanceSetting(db,"poll_create_cost")` through `spend()` in the same transaction.
Broadcast `{t:"poll.updated", conversationId, pollId, action}` via `hub.broadcast`.
Events: `poll.created`, `poll.voted`, `poll.option_added`, `poll.closed`. Sweep every
30 s calls `closeExpired`.

## Surfaces — branch `feat/surfaces` (`bt-surfaces`)

Owns `src/server/surfaces/**`, `src/server/plugins/surfaces.ts`, `test/surfaces/**`.

| Method | Path | Auth | Answer |
|---|---|---|---|
| GET | `/api/conversations/:id/surface` | member | `{topic: string|null, backgroundUrl: string|null}` |
| PATCH | `/api/conversations/:id/topic` | channel owner/admin | `{topic: string|null}` (≤140) → surface |
| POST | `/api/conversations/:id/background` | channel owner/admin | multipart image ≤5 MB → surface |
| DELETE | `/api/conversations/:id/background` | channel owner/admin | surface |
| GET | `/api/conversations/:id/background` | member | image bytes, private immutable cache |
| GET | `/api/conversations/:id/pins` | member | `{pins: PinnedMessageView[]}` |
| POST | `/api/messages/:id/pin` | member | `{replaceMessageId?: number}` → `{pins}`; charges `pin_cost` (or `pin_swap_cost` when replacing, atomically unpinning the old one); 409 `pin_limit` at 5 |
| DELETE | `/api/messages/:id/pin` | member | `{ok:true}`; charges `unpin_cost`; 404 `not_pinned` |
| PATCH | `/api/me/flair` | user | `{flair: string|null}` (trim, ≤16 chars) → `{flair: FlairView}` |
| GET | `/api/users/:id/flair` | user | `FlairView` |

`src/server/surfaces/effects.ts` exports `applyEffect(db, hub, kind, params, now)` for
`set_channel_background {channelId, mediaId}` (media resolved from `attachments`,
`kind='image'`), `clear_channel_background {channelId}`, `set_channel_topic {channelId,
topic}`, `set_member_flair {userId, flair}`, `suppress_member_flair {userId,
durationHours?=8}`, `overwrite_member_flair {userId, flair, durationHours?=8}`,
`set_member_voice {userId, voice}`. It throws `AppError` with a clear code on bad
parameters; channel kinds are `channel` only for background/topic. A sweep every 30 s
deletes expired `flair_overrides` rows and emits `flair.restored`. Messages deleted by
cascade lose their pins automatically. Events: `pin.added`, `pin.removed`, `pin.swapped`,
`channel.topic_set`, `channel.background_set`, `channel.background_cleared`,
`flair.updated`, `flair.suppressed`, `flair.overwritten`, `flair.restored`.

## Client — chat — branch `feat/client-chat` (`bt-client-chat`)

Owns `src/client/chat/**`, `src/client/pages/settings/**`. Do not edit `src/client/api.ts`
or `src/client/admin/**`; add local helpers in your own folder.

- Polls: a polls area in the thread pane (above the composer or from the header) listing
  the conversation's polls; create dialog (question, yes/no | fixed | open, single |
  multiple, options, duration); vote buttons honouring single/multiple; add-option field
  for open polls; Close for creator/owner; live refresh on `poll.updated`. Show token
  cost and handle 409 `insufficient_tokens` with a clear message.
- Pins: Pin/Unpin in the message action menu with the cost, header pinned panel
  (jump to message), refresh `pin.updated` via existing message frames + refetch.
- Channel surface: topic line in the header and background behind the message pane with
  a contrast-safe scrim (`--surface` overlay), fetched from `/surface`; hidden in groups.
- Flair: show beside author names and on the profile card (cache `/api/users/:id/flair`);
  settings page gains a flair input (≤16) saving through `PATCH /api/me/flair`.
- Tokens: balance on the profile card from `/api/tokens/user/:id`, "Send tokens" button
  and dialog (amount + confirm) calling `/api/tokens/transfer`, with errors surfaced.

## Client — admin — branch `feat/client-admin` (`bt-client-admin`)

Owns `src/client/admin/**`. Add a Governance settings screen to the console (nav entry)
listing the six settings (`daily_grant`, `poll_create_cost`, `agent_invoke_cost`,
`pin_cost`, `unpin_cost`, `pin_swap_cost`) as editable integers loaded from
`GET /api/admin/governance/settings` and saved per row through `PATCH` with
`{key, value}`; surface errors inline. Put API calls in `src/client/admin/api.ts`.

## Wave 2 (after the above merge) — actions stream

`actions` catalogue admin CRUD, proposals (yes/no poll + cost), execution sweep using
`applyEffect`, admin UI. Not part of this wave.
