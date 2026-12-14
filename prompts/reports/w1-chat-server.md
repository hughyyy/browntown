# W1-B — CHAT-SERVER

## Landed
- `conversations/service.ts` — group/DM/channel create, `dm_key` + unique-retry idempotency, rename/avatar, `setMembers` (add/remove/promote), leave, archive, post policy, summaries (unread, mention count, last-message preview, members, DM peer), `assertMember` / `openForRead`.
- `messages/service.ts` — `send` (≤8000 cp, ≤4 own unclaimed drafts claimed, mentions, FTS, one txn), `edit`, `softDelete`, `page` (id cursor, cap 50), `toggleReaction`; publishes `message.new|updated|deleted`.
- `search/service.ts` — `messages_fts` ∪ `transcriptions_fts`, each joined to membership; conversation/author filters; de-duped by message; `<mark>` snippets; ≤50.
- `plugins/conversations.ts` — AUTH's `originGuard`/`requireUser` on the plugin, `caller()` in handlers, zod bodies/queries, 30/min/user on send + search.
- `test/chat/{helpers,conversations,messages,search,avatar}.test.ts` — 23 tests.

## Verify
`npx tsc -p tsconfig.server.json --noEmit` → no output, exit 0.
`node --import tsx --test test/chat/*.test.ts` → `tests 23 / pass 23 / fail 0` (2.5 s). Covers: member read vs non-member 404, removal immediate (404 + socket 4001), DM idempotent (concurrent + reversed), delete hidden from page/search/reactions, mention rows + unread, admins-only channel posting + archive, duplicate-timestamp pagination, attachment claims, edit author-only, per-user 429, conversation avatars (owner/admin, 404, replace deletes the old key), attachment transcription state (pending/done/failed, none after delete).

Real server (`:3199`, seeded sessions), responses trimmed to decisive fields:
```
POST /api/conversations {"kind":"group","name":"Launch"} → 201 id=1
POST /api/conversations/1/messages {"body":"the falcon has landed"} → 201 id=1 clientNonce=null
GET  /api/conversations/1/messages → 200 [{"id":1,"body":"the falcon has landed"}]
PATCH /api/messages/1 {"body":"the falcon has landed (edited)"} → 200 editedAt=1797243642305
GET  /api/search?q=falcon → 200 [{"messageId":1,"source":"message","snippet":"the <mark>falcon</mark> has landed (edited)"}]
DELETE /api/messages/1 → 200 {"ok":true}
GET  /api/search?q=falcon → 200 []
GET  /api/conversations/1/messages → 200 {"messages":[],"hasMore":false}
GET  /api/conversations/1/messages as outsider → 404 {"error":{"code":"not_found","message":"Not found"}}
```

## Routes (prefix `/api`; every one authenticated; errors `{error:{code,message}}`)
| Method | Path | Success body | Codes |
|---|---|---|---|
| GET, POST | `/conversations` | `{conversations:[…]}`, 201 `{conversation}`; POST `{kind:group\|channel\|dm,…}` | 403 forbidden, 400 invalid_member/validation |
| PATCH | `/conversations/:id` | `{conversation}`; `{name?,avatarKey?,postPolicy?,isArchived?,add?,remove?,promote?}` | 403 forbidden, 409 conflict, 400 last_owner |
| POST | `/conversations/:id/leave` | `{kind}` | 400 last_owner, cannot_leave_dm |
| GET | `/conversations/:id/messages` | `{messages,hasMore}`; `?before=&after=&limit=` | 404 |
| POST | `/conversations/:id/messages` | 201 `{message,clientNonce}`; `{body?,attachmentIds?,clientNonce?}` | 403 post_forbidden/archived, 400 invalid_attachment/empty_message, 429 |
| PATCH, DELETE | `/messages/:id` | `{message}`, `{ok:true}` | 403 forbidden, 404 |
| POST | `/messages/:id/reactions` | `{message}`; `{emoji}` toggled | 400 invalid_emoji, 404 |
| GET | `/channels` | `{channels:[…]}`; `?includeArchived=true` | — |
| GET | `/search` | `{results:[…]}`; `?q=&conversationId=&authorId=&limit=` | 404 non-member filter, 429 |

Summary shape: `{id,kind,name,avatarUrl,postPolicy,isArchived,createdBy,createdAt,joined,role,unreadCount,unreadMentions,lastMessage,lastActivityAt,members,peer}`.

## Service contracts
- `createConversationService({db,hub,now?})`: `assertMember(cid,uid)→{conversation,membership,isAdmin}` (404 for every non-member, admins included), `openForRead`, `createGroup`, `getOrCreateDm`, `createChannel`, `update`, `setMembers`, `leave`, `setArchived`, `setPostPolicy`, `getForUser`, `listForUser`, `listChannels`, `memberIds`.
- `createMessageService({db,hub,conversations,now?})`: `send(authorId,cid,{body?,attachmentIds?})→Message`, `edit(authorId,mid,body)`, `softDelete(actorId,mid)`, `page(viewerId,cid,{before?,after?,limit?})`, `toggleReaction(uid,mid,emoji)`.
- `createSearchService({db,conversations})`: `search(viewerId,{q,conversationId?,authorId?,limit?})→SearchHit[]` (`{messageId,conversationId,authorId,createdAt,source,snippet,attachmentId}`).

## Downstream
- REALTIME: I publish only the three message frames. `GET /conversations/:id/messages` is the channel-open write (cursor=max, `D-29`); `/leave`/removal close group sockets via `hub.dropUser` (all of that user's sockets). Unread excludes own messages; `unreadMentions` joins `message_mentions` + the cursor.
- MEDIA: `attachments.message_id` is NULL until my send claims it (`uploaded_by` = author, ≤4, one txn) — that claim is what makes the draft servable. Channels pass `app.access.isMember`; a deleted message 404s, while my soft delete keeps the attachment row and file.
- STT: write `transcriptions_fts(text, attachment_id)`; I join via `attachments.message_id` and exclude `messages.deleted_at`, so a deleted note's transcript disappears from search.
- Client: the send response echoes `clientNonce`; frames carry none (protocol fixed). `after=` pages ascend oldest-first; `before=`/default descend. Member avatars are `/api/users/<id>/avatar` (AUTH).

## Friction / not verified
- `setMembers.remove` refuses the caller (409, use `/leave`), so the ≥1-owner check is enforced on `/leave`; `remove` cannot zero owners.
- A channel mention creates the mentioned user's membership row (cursor = previous max) so the mention is unread; editing a message to add a mention only flags existing members. FTS `UNINDEXED` integers are REAL (joins cast); `post_policy` is `everyone` for groups/DMs where it is meaningless. Not verified: the unique-retry with a second writer, browser rendering (W2).

## Deltas (follow-ups)
- `POST /conversations/:id/avatar` (multipart ≤5 MB, 20/h/user): group owner or channel admin, checked **before bytes are read**; `putImage(buf,'avatar')` → `conversations.avatar_key` → previous key+thumb unlinked (bytes first, row second; a lost race deletes the new file). 415 `unsupported_media_type|unsupported_image`, 413 `payload_too_large`. `GET` the same path: `assertMember` (channels readable by every user, `D-03`), 404 when unset, `image/webp`, `nosniff`, `inline`, `private, max-age=31536000, immutable`. Every summary's `avatarUrl` is `/api/conversations/<id>/avatar` when set.
- `test/chat/avatar.test.ts` (4): owner sets + member 403 + outsider 404, replace deletes the old key, channel admin-only + any-user read, JSON/fake-image/5 MB+1 refused. Live curl: upload 200, read 200 `image/webp` 228 B with these headers, outsider 404, replace left exactly one key's main+thumb. Caveat: the URL is stable across replaces while the header is `immutable`, so a browser can pin a replaced avatar; AUTH's `/api/users/:id/avatar` uses `private, no-cache` — say the word and I switch (or version the URL).
- Attachment transcription reads: every attachment in a message DTO (page, send, edit, reaction responses) carries `transcription: {status,text,language,confidence} | null`, joined by `attachment_id`; null for images/GIFs and when no row exists. Deleted messages never reach a DTO, so no state leaks (rows retained). Types `MessageView`/`MessageAttachment` live in `messages/service.ts`; frames carry the same objects but a client parsing with the shared schema strips the field. `test/chat` adds pending/done/failed and post-delete cases (23/23 pass).
