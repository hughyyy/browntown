# Observe — structured events for the console log

**Landed.** `src/server/observability/events.ts` (helper + stable event union + redaction),
`src/server/plugins/observability.ts` (`http.failure`, global hooks), `src/server/plugins/client-events.ts`
(`POST /api/client-events`), instrumentation in auth/admin/conversations/messages/agents/media/tts/realtime,
`src/client/client-events.ts` plus the two client call sites (GifPanel search failure, read-aloud failure).
Each line is pino `info` (or `warn`/`error` for failures) with `event` **and** a `msg` of
`event key="value" …`; `GET /api/admin/logs` renders `msg`, so the console view is readable while the JSON
keeps the same scalar fields.

**Registration (orchestrator patch to `app.ts`, not made here):**
```ts
import observabilityPlugin from "./plugins/observability.js";
import clientEventsPlugin from "./plugins/client-events.js";
await app.register(observabilityPlugin);
await app.register(clientEventsPlugin, { prefix: "/api" });
```
`observabilityPlugin` sets Fastify's `skip-override` symbol so its hooks cover every route (the mechanism
`fastify-plugin` uses); registering it late is safe and verified. Until this patch lands the server emits
nothing and `/api/client-events` is 404. Tests register both plugins the same way.

| event | fires from | scalar fields |
|---|---|---|
| `auth.login.success` / `auth.login.failed` | `plugins/auth.ts` login | handle, userId, sessionId / handle, reason (`unknown_handle`/`inactive_account`/`wrong_password`) |
| `auth.logout`, `session.revoked` | `plugins/auth.ts` logout, DELETE /sessions/:id, password change, invite redeem | userId, sessionId, reason, current |
| `auth.register`, `invite.redeemed` | `plugins/auth.ts` invite accept | userId, handle, targeted, inviteId (hash prefix) |
| `auth.password_change` | `plugins/auth.ts` | userId, revokedSessions |
| `invite.created` / `invite.revoked` | `plugins/auth.ts` POST /invites; `admin/service.ts` reset link + revoke | targeted, handle|inviteId, by, expiresAt, count |
| `user.updated` / `user.role_changed` / `user.deactivated` | `plugins/auth.ts` PATCH /me, handle; `admin/service.ts` updateUser | userId, field names, by / isAdmin / by |
| `pairing.code_minted` / `.opened` / `.approved` / `.denied` / `.claimed` | `plugins/auth.ts` pairing routes | userId, expiresAt, ip (masked), status |
| `conversation.created` | `conversations/service.ts` createGroup/createChannel/getOrCreateDm (new row only) | conversationId, kind, createdBy, members/postPolicy |
| `conversation.member_added` / `.member_removed` | `conversations/service.ts` setMembers | conversationId, userId, by |
| `conversation.left` / `.deleted_empty` | `conversations/service.ts` leave | conversationId, kind, userId, deleted / lastMember |
| `conversation.owner_transferred` | `conversations/service.ts` transferOwner | conversationId, kind, userId, by |
| `message.sent` | `messages/service.ts` send | messageId, conversationId, conversationKind, authorId, chars, attachmentKinds, mentions |
| `message.edited` / `message.deleted` | `messages/service.ts` edit/softDelete | messageId, conversationId, authorId, chars / actorId, byAdmin |
| `media.upload` / `media.rejected` | `media/uploads.ts` both upload routes | userId, kind, bytes, mime, durationMs / reason |
| `media.served_not_found` | `media/serve.ts` every 404 branch | userId, reason (`not_found`/`not_member`/`no_thumbnail`/`file_missing`…), attachmentId |
| `transcription.retry` | `media/transcriptions.ts` | attachmentId, userId, conversationId |
| `tts.request` / `tts.failed` | `tts/service.ts` provider synthesis | userId, chars, provider, voice / code |
| `agent.run_queued` | `messages/service.ts` after enqueue | runId, agentId, conversationId, messageId |
| `agent.run_started` / `run_done` / `run_failed` / `budget.exhausted` | `agents/runner.ts` | runId, agentId, provider, model / tokens, costMicros, toolCalls / error / spentMicros, budgetMicros |
| `provider.token_set` / `token_removed` | `plugins/auth.ts` provider routes | provider, last4 (never the value) |
| `function.changed` | `plugins/auth.ts` PUT /admin/functions/:function | function, provider, model, voice |
| `ws.connected` / `ws.disconnected` | `realtime/connections.ts` | userId, sessionId, reason (`normal`/`going_away`/`session_revoked`/…) |
| `http.failure` | `plugins/observability.ts` onSend+onResponse | status, method, route pattern, code, requestId (warn 4xx / error 5xx) |
| `client.gif.search_failed`, `client.tts.failed` (allowlist also: `gif.unavailable`, `gif.search_ok`, `ws.closed`, `media.failed`, `ui.error`) | `POST /api/client-events`, 60/min/user, strict `{event, detail≤200}` | userId, detail (short code) |

**Never logged:** bodies/transcripts, prompts/provider responses, passwords, session tokens, cookie values,
invite/pairing codes (hash prefix only), provider tokens (last4 only), full IPs, URLs (route patterns only),
typing/presence/read activity, successful responses (Fastify's access log covers them). The helper drops
`token|secret|password|authorization|cookie` fields, arrays/objects and reserved pino keys.

**No server-side `gif.search`:** `D-27` runs Klipy in the browser; outcomes are the allowlisted
`client.gif.search_ok|failed` / `client.gif.unavailable`.

**Verified:** `npm test` 232/232, `npm run typecheck` clean. New tests: redaction, allowlist/length rejection,
401, 60/min limit, `http.failure` 403/404/429 (+ a 200 GET absent), chat/media fields. Updated one incidental
assertion in `test/chat/agent-runtime.test.ts` (budget refusal logs started/exhausted/failed).
