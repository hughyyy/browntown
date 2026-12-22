# Polls stream report (branch `feat/polls`)

## What landed
- `src/server/polls/service.ts` — exports exactly the 7 contract functions:
  `createPoll`, `getPoll`, `listPolls`, `vote`, `addOption`, `closePoll`,
  `closeExpired`. Mutating functions accept an optional trailing
  `logger?: EventLogger` (plugin passes `app.log`); contract callers need not pass it.
- Groups only: `not_group` 400 for DM/channel/self; non-members and missing polls 404.
- Creation validates question ≤200 chars, fixed 2–10 options ≤80, yes/no fixed
  Yes/No, open 0+ initial options, duration default 24h / max 168h. Charges
  `governanceSetting('poll_create_cost')` via `spend()` inside the poll/options
  transaction (ref_type `poll`, ref_id = poll id); insufficient tokens 409 leaves
  no poll and no spend.
- Voting: membership + open check; `single` requires exactly 1, `multiple` accepts
  a set; vote change replaces the caller's rows atomically (PK per option).
  Closed/expired polls → 409 `poll_closed`.
- Open-poll options: `addedBy` recorded, label trimmed ≤80, case-insensitive
  duplicate → 409 `duplicate_option`; non-open → 409 `not_open`;
  closed → 409 `poll_closed`.
- Close: creator, group `owner` role or site admin who is a group member;
  ordinary member 403; idempotent (same `closedAt`, no duplicate frame/event).
- `closeExpired(db, hub, now)` closes due polls once, returns count, broadcasts
  and emits. Plugin starts a 30 s `setInterval` sweep, `timer.unref()`, cleared
  on `onClose`.
- `hub.broadcast({t:"poll.updated", conversationId, pollId, action})` on
  created/voted/option/closed. Events: `poll.created`, `poll.voted`,
  `poll.option_added`, `poll.closed` with ids only (no question/labels).
- `src/server/plugins/polls.ts` default export, prefix `/api`: all six routes,
  `originGuard` + `requireUser`, zod strict bodies, invalid route ids 404.
- Tests in `test/polls/{helpers,polls,sweep}.test.ts` cover all requested cases.

## Tests / checks
- `npx tsc -p tsconfig.server.json --noEmit` — clean.
- `node --import tsx --test test/polls/*.test.ts` — 11 tests, 11 pass, 0 fail.

## Downstream / orchestrator must know
- Register `src/server/plugins/polls.ts` with prefix `/api` in `app.ts` at merge.
- Helper-only contract addition: optional `logger` last parameter on mutating
  service functions; no other runtime exports.
- `listPolls` orders newest first (`id DESC`).
- Response shapes match contract: `{poll}`, `{polls}`; POST create 201.
- Service fields in events: `pollId`, `conversationId`, plus `createdBy`/`userId`/
  `optionId`/`actorId`/`automatic` as applicable.

## Not verified / stubbed
- Timer interval itself was not waited in real time (30 s); `closeExpired` was
  exercised directly including hub frames. Plugin close clears the timer.
- No client UI in this stream; `app.ts` untouched per instructions.
