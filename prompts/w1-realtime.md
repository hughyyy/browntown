# Dispatch W1-C — REALTIME: WebSocket route, presence, typing, read cursors

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-06, D-23, D-29), `docs/01-requirements.md` (FR-9 presence rules, FR-26, FR-14) and
`docs/02-architecture.md` §5, §7. You own the live connection; you do not own messages.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~110k in / 28k out, 2–3 h
- Why this tier: upgrade-time auth, subscription filtering and presence lifecycle are
  where a plausible bug leaks messages or pins a socket to a revoked session
- Outputs: your paths + `prompts/reports/w1-realtime.md`

## Target

Own exactly: `src/server/plugins/realtime.ts`, `src/server/realtime/**` except `hub.ts`,
`test/realtime/**`. Read-only: `app.ts`, `db.ts`, `shared/**`, `realtime/hub.ts`, the other
plugins.

## Change

1. `realtime/connections.ts` — upgrade handling for `GET /ws`: read the `bt_session`
   cookie, validate through the AUTH session service if it is importable, otherwise via
   the `app.access` decorator W0 provided; reject with 401 before the upgrade. On connect
   register with the hub, send `{t:'hello', ...}`, and on close unregister.
2. Heartbeat — native WS ping every 25 s (Cloudflare drops idle sockets), terminate when a
   pong is missing for 60 s. No new protocol frames.
3. `realtime/presence.ts` — per-user state from: socket count, page visibility reported by
   the client (`{t:'presence', state:'online'|'away'}`), and 5-minute input idleness.
   Transitions: online ↔ away immediately on visibility; idle > 5 min → away; no sockets
   for 60 s → offline. Persist `users.last_seen_at` and append `presence_events`; prune
   rows older than 7 days on a timer. Broadcast `presence.changed` to users sharing at
   least one conversation (channels count as shared with every registered user).
4. `realtime/typing.ts` — `{t:'typing', conversationId}` accepted only from members of a
   `dm` or `group` (channels ignored), throttled to one broadcast per user per conversation
   per 3 s, released with `until = now + 6000`.
5. `realtime/reads.ts` — `{t:'read', conversationId, messageId}` validates membership,
   advances `conversation_members.last_read_message_id` monotonically (never backwards),
   publishes `read.updated`.
6. Session revocation — subscribe to the hub's session check so a revoked session's sockets
   close with code 4001 (`session.revoked` frame first). Confirm this works when AUTH's
   revoke endpoint is exercised later; if the hook needs one line in AUTH, note it in your
   report instead of editing their file.
7. Tests (`test/realtime/**`, real `app.listen(0)` plus a `ws` client): unauthenticated
   upgrade fails; hello arrives; typing is throttled; typing from a non-member is dropped;
   read cursor never regresses; presence flips to away on `presence` frame and to offline
   after socket close; a broadcast reaches only members.

## Constraints

- Use the frames already in `src/shared/protocol.ts`; do not add or edit frames.
- Publish through `hub.broadcast` / `hub.toUser`; never iterate sockets yourself.
- No message writes, no media.
- Targeted tests and `npx tsc -p tsconfig.server.json --noEmit` only.

## Acceptance

Paste typecheck + test output, and a short `wscat`/`node` transcript: open a socket with a
valid cookie → hello → send typing → receive the frame → close → presence offline appears
in another user's socket. Write `prompts/reports/w1-realtime.md` with the frame handling
table, the presence state machine, and anything AUTH or MEDIA must wire.
