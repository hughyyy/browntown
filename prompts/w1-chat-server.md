# Dispatch W1-B — CHAT-SERVER: conversations, messages, channels, search

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-03, D-08, D-10, D-11, D-28, D-29, D-30), `docs/01-requirements.md` §4–§6, and
`docs/02-architecture.md` §3, §4, §7. This is the data plane: every read is
membership-checked, deleted means hidden.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~150k in / 40k out, 3–4 h
- Why this tier: the authorization invariants and the soft-delete/search boundary are
  where a plausible implementation leaks private messages
- Outputs: your paths + `prompts/reports/w1-chat-server.md`

## Target

Own exactly: `src/server/plugins/conversations.ts`, `src/server/conversations/**`,
`src/server/messages/**`, `src/server/search/**`, `test/chat/**`. Read-only everywhere
else, including `app.ts`, `db.ts`, `shared/**`, `realtime/hub.ts` and other stubs.

## Change

1. `conversations/service.ts`
   - `createGroup(creatorId, {name, memberIds, avatarKey?})` → owner row for the creator,
     member rows for the rest, name 1–64.
   - `getOrCreateDm(a, b)` → uses `conversations.dm_key` (`min:max`) and is idempotent
     under concurrent calls (unique constraint + retry).
   - `createChannel(adminId, {name, postPolicy})` (admin only), `rename`, `setMembers`
     (add/remove/promote owner; the last owner cannot be removed), `leave(userId)`,
     `archive`.
   - `listForUser(userId)` → DMs, groups, channels with last message preview, unread
     count (messages after the member's `last_read_message_id`), and DM peers.
   - `assertMember(conversationId, userId)` → the single authorization helper every other
     module uses. Admins get no exception (D-30). Removed members fail immediately.
2. `messages/service.ts`
   - `send(authorId, conversationId, {body?, attachmentIds?, clientNonce?})` — body ≤8000,
     at most 4 attachments, attachments must be `uploaded_by = author` and unclaimed;
     claim them and insert the message in one transaction; parse `@handle` mentions into
     `message_mentions`; write `messages_fts`; publish `message.new` through the W0 hub.
   - `edit(authorId, messageId, body)`, `softDelete(actorId, messageId)` — author or admin,
     sets `deleted_at`, deletes the FTS row, retains body and attachments (D-10).
   - `page(conversationId, {before?, after?, limit})` — newest-first default, cap 50,
     never returns deleted rows or attachments of deleted messages.
   - `toggleReaction(userId, messageId, emoji)` with a fixed allowed emoji set plus a
     single-emoji validator.
   - Channel posting policy: `postPolicy='admins'` refuses a plain member's send (403
     `post_forbidden`).
3. `search/service.ts` — FTS5 across **both** indices: `messages_fts` (message text) and
   `transcriptions_fts` (written by the STT worker when a transcript lands), each joined
   to membership; optional conversation/author filters, 50 results, snippets, de-duplicated
   by message, deleted rows excluded by the FTS delete. Transcript hits must render like
   text hits (FR-27).
4. `plugins/conversations.ts` routes (all authenticated, membership-checked in the
   handler, not the client): `GET/POST /conversations`, `PATCH /conversations/:id`,
   `GET /channels`, `GET /conversations/:id/messages`, `POST
   /conversations/:id/messages`, `PATCH/DELETE /messages/:id`, `POST
   /messages/:id/reactions`, `POST /conversations/:id/leave`, `GET /search?q=`. Validate
   every body with zod; return `{error:{code,message}}` shapes consistent with W0.
5. Tests: a member can read; a non-member gets 404 (not 403, to avoid existence leaks);
   a removed member loses access in the same call; DM creation is idempotent across two
   concurrent calls; soft delete hides from page, search and reactions; mention rows are
   written and the unread flag is visible to the mentioned user; channel `admins` policy
   blocks members; pagination is stable with duplicate timestamps.

## Constraints

- No direct WS handling; publish only through `hub.broadcast(conversationId, frame)`.
- No media bytes; MEDIA owns files and the `attachments` inserts (you claim drafts).
- Do not edit `src/shared/protocol.ts`; the frames you need already exist.
- Targeted tests only: `node --import tsx --test test/chat/**` and
  `npx tsc -p tsconfig.server.json --noEmit`.

## Acceptance

Paste the output of typecheck and the chat tests, plus a `curl` transcript of: create
group → send → page → edit → delete → search returns nothing for the deleted row →
non-member read 404. Write `prompts/reports/w1-chat-server.md` with the final route table,
the service signatures MEDIA/REALTIME may call, and any schema friction you hit.
