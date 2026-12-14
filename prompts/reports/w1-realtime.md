# W1-C — REALTIME (FR-9, FR-26, FR-14; D-23/D-29/D-34)

## Landed
`src/server/realtime/{connections,presence,typing,reads}.ts`, `plugins/realtime.ts`,
`test/realtime/{helpers.ts,realtime.test.ts}`; `hub.ts`, `app.ts`, `shared/**` and other plugins untouched.
Upgrade: `GET /ws` `preValidation` resolves `bt_session` via AUTH's `readSessionToken` → `resolveSession`, so
no cookie / bad token / deactivated account gets 401 before the upgrade. Then hub register → `hello` →
presence `connected`. Native ping every 25 s; `terminate()` when the last pong is >60 s old (transport only).

## Frame handling
| client frame | guard | effect | server frame |
|---|---|---|---|
| `presence{state}` | live session | visibility + activity feed the state machine | `presence.changed` on a transition |
| `typing{conversationId}` | convo is `dm`/`group`, unarchived, member | 3 s throttle per user+convo | `typing`, `until = now+6000`, to members |
| `read{conversationId,messageId}` | member; message in convo; monotonic UPDATE | advances `last_read_message_id` | `read.updated` only when it advanced |
| anything else | `parseClientFrame` → null | dropped silently | — |

Realtime emits `hello`, `presence.changed`, `typing`, `read.updated`, `session.revoked`, all through
`hub.broadcast`/`hub.toUser`; `message.*` and `transcription.updated` stay with CHAT-SERVER/MEDIA.

## Presence state machine
Per user `{sockets, visible, lastActivityAt, offlineSince, state}`; `derive(now)`: `sockets == 0` → `offline`
after the 60 s grace, else keep the last state (reloads must not flap); `!visible` → `away`; `idle ≥ 5 min`
→ `away`; else `online`. Transitions write `users.last_seen_at` + a `presence_events` row in one transaction,
then broadcast `presence.changed` to DM/group co-members — every active user once the subject has a channel
row. Tick 5 s; events >7 days pruned hourly; `NODE_ENV=test` compresses timings (2 s / 120 ms / 20 ms).

## Revocation
`hub.ts` is read-only, so the socket registered with the hub is a wrapper: on a 4001 close it sends
`{t:'session.revoked'}` first when the session is really dead, then closes. AUTH's landed `endSession`
(revoke row → `hub.toUser` → `hub.dropSession`) already works: the revoked row trips the hub filter and the
wrapper supplies the frame. A 25 s sweep re-checks `isActiveSession` as the backstop. `hub.dropUser` (group
removal, D-34) also closes 4001 but sends no `session.revoked`; the shell must reconnect, not log out.

## Acceptance
`npx tsc -p tsconfig.server.json --noEmit` → exit 0, no output.
`node --import tsx --test test/realtime/realtime.test.ts` → 10 pass / 0 fail (401 paths; hello; typing
throttle/non-member/channel drop; monotonic read cursor; away/offline/idle with persisted events; member-only
broadcast; `dropUser` vs revoke close codes).

```
alice  ←  {"t":"hello","userId":1,"serverTime":1797243364390}
bob    ←  {"t":"hello","userId":2,"serverTime":1797243364400}
alice  →  {"t":"typing","conversationId":1}
bob    ←  {"t":"typing","conversationId":1,"userId":1,"until":1797243370405}
alice  ×  socket closed
bob    ←  {"t":"presence.changed","userId":1,"state":"offline"}
```

## Downstream
- **AUTH**: no edit needed for revoke. Gap: `users/service.ts` `presenceOf` maps `hub.isOnline` to
  online/offline, so `away` never shows over REST (ask REALTIME for a `presenceState(app, userId)` accessor).
- **CHAT-SERVER**: a read frame advances only an existing `conversation_members` row — opening a channel
  (D-29) must create it first; removal must call `hub.dropUser(userId)`.
- **MEDIA**: nothing to wire; broadcast `transcription.updated` through the hub.
- **Shell**: send `{t:'presence'}` on `visibilitychange` and on input (resets the 5 min idle clock).

## Not verified
Heartbeat terminate path (needs a non-ponging client for 60 s); 7-day pruning only as SQL at boot; no browser
client exists yet.

## Delta — REST presence (AUTH handoff closed)
- `PresenceService.state(userId)` returns the live `derive(now)` result (`offline` for an unknown user).
- `app.presence` is decorated in `connections.ts`; `plugins/realtime.ts` registers with Fastify's
  `skip-override` symbol (what `fastify-plugin` sets — the package is not a declared dependency) because
  encapsulation otherwise hides the decorator from sibling plugins, AUTH included.
- `users/service.ts` `presenceOf(app, userId)` reads `app.presence.state(id)`, falling back to
  `hub.isOnline` when the decorator is absent. `plugins/auth.ts` updated at all **7** call sites (the
  follow-up said eight; only seven existed).
- New test: hidden-tab socket sends `presence: away` → `GET /api/users/:id` (another user's cookie)
  returns `presence: "away"`.
- Verified after the change: `npx tsc -p tsconfig.server.json --noEmit` exit 0; realtime 11/11; auth 50/50.
- The "ask REALTIME for a `presenceState` accessor" note above is closed by this delta.

## Delta — FR-48 recording activity (server half, no shared edits)
- New `realtime/recording.ts`, dispatched from `connections.ts` on the existing `recording` frame; the typing
  path is untouched.
- Accepts `dm`/`group` only, after membership, and drops the notes-to-self conversation (`FR-44`/`D-36`): a
  conversation with no member other than the sender shows no activity. Channels are dropped before membership
  (every user is a channel member).
- A start broadcasts `{t:'activity',kind:'recording',active:true,until:now+6000}`, throttled to one per
  user+conversation per 3 s. A stop is never throttled: it broadcasts `active:false,until:now` and resets the
  window so the next start announces at once. The sender's own socket receives it (as with typing); hiding
  the reader's own activity is client-side (`FR-48`).
- Tests: member broadcast with a ~6 s `until` and a throttled repeat; non-member, channel and notes-to-self all
  dropped; stop clears immediately and the next start still broadcasts.
- Verified: `npx tsc -p tsconfig.server.json --noEmit` exit 0; realtime suite 14/14.
