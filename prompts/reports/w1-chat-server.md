# W1-B — CHAT-SERVER
## Landed
- `conversations/service.ts` — group/DM/channel create, `dm_key` + unique-retry idempotency, rename/avatar, `setMembers` (add/remove), leave (last exit deletes the group), archive, post policy, summaries (unread, mention count, last-message preview, members, DM peer), `assertMember` / `openForRead`.
- `messages/service.ts` — `send` (≤8000 cp, ≤4 own unclaimed drafts claimed, mentions, FTS, one txn), `edit`, `softDelete`, `page` (id cursor, cap 50), `toggleReaction`; publishes `message.new|updated|deleted`.
- `search/service.ts` — `messages_fts` ∪ `transcriptions_fts`, each joined to membership; conversation/author filters; de-duped by message; `<mark>` snippets; ≤50.
- `plugins/conversations.ts` — AUTH's `originGuard`/`requireUser` on the plugin, `caller()` in handlers, zod bodies/queries, 30/min/user on send + search.
- `test/chat/{helpers,conversations,messages,search,avatar,membership,admin,self,mention-spans}.test.ts` — 39 tests.
## Verify
`npx tsc -p tsconfig.server.json --noEmit` → no output, exit 0.
`node --import tsx --test test/chat/*.test.ts` → `tests 39 / pass 39 / fail 0` (2.5 s). Covers: member read vs non-member 404, removal immediate (404 + socket 4001), DM idempotent (concurrent + reversed), delete hidden from page/search/reactions, mention rows + unread, admins-only channel posting + archive, duplicate-timestamp pagination, attachment claims, edit author-only, per-user 429, conversation avatars (owner/admin, 404, replace deletes the old key), attachment transcription state, D-53 membership (solo group, member add, owner-only removal, no promote, last-member delete), D-54 admin metadata + ownership transfer, notes-to-self (one per user, pinned, send/page), mention spans (exact offsets, edit recompute, boundary/inactive filters, cascade).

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
| GET, POST | `/conversations`, `/conversations/self` | `{conversations:[…]}`, 201 `{conversation}`; `self` returns the caller's notes-to-self | 403 forbidden, 400 invalid_member/validation |
| PATCH | `/conversations/:id` | `{conversation}`; `{name?,avatarKey?,postPolicy?,isArchived?,add?,remove?}` | 403 forbidden, 409 conflict, 400 validation |
| POST | `/conversations/:id/leave` | `{kind,deleted}` | 400 cannot_leave_dm |
| GET | `/conversations/:id/messages` | `{messages,hasMore}`; `?before=&after=&limit=` | 404 |
| POST | `/conversations/:id/messages` | 201 `{message,clientNonce}`; `{body?,attachmentIds?,clientNonce?}` | 403 post_forbidden/archived, 400 invalid_attachment/empty_message, 429 |
| PATCH, DELETE | `/messages/:id` | `{message}`, `{ok:true}` | 403 forbidden, 404 |
| POST | `/messages/:id/reactions` | `{message}`; `{emoji}` toggled | 400 invalid_emoji, 404 |
| GET | `/channels` | `{channels:[…]}`; `?includeArchived=true` | — |
| GET | `/search` | `{results:[…]}`; `?q=&conversationId=&authorId=&limit=` | 404 non-member filter, 429 |
| GET, PATCH | `/admin/conversations`, `/admin/conversations/:id/owner` | `{conversations}`; PATCH `{userId}` → `{conversation}` (admin only) | 403 forbidden, 400 invalid_member/not_supported, 404 |

Summary shape: `{id,kind,isSelf,name,avatarUrl,postPolicy,isArchived,createdBy,createdAt,joined,role,unreadCount,unreadMentions,lastMessage,lastActivityAt,members,peer}`.

## Service contracts
- `createConversationService({db,hub,now?})`: `assertMember(cid,uid)→{conversation,membership,isAdmin}` (404 for every non-member, admins included), `openForRead`, `createGroup`, `getOrCreateDm`, `createChannel`, `update`, `setMembers` (`{add?,remove?}`), `leave(...,{onConversationDeleted(storageKeys)})→{kind,deleted}`, `setArchived`, `setPostPolicy`, `getForUser`, `listForUser`, `listChannels`, `memberIds`.
- `createMessageService({db,hub,conversations,now?})`: `send(authorId,cid,{body?,attachmentIds?})→Message`, `edit(authorId,mid,body)`, `softDelete(actorId,mid)`, `page(viewerId,cid,{before?,after?,limit?})`, `toggleReaction(uid,mid,emoji)`.
- `createSearchService({db,conversations})`: `search(viewerId,{q,conversationId?,authorId?,limit?})→SearchHit[]` (`{messageId,conversationId,authorId,createdAt,source,snippet,attachmentId}`).

## Downstream
- REALTIME: I publish only the three message frames. `GET /conversations/:id/messages` is the channel-open write (cursor=max, `D-29`); `/leave`/removal close group sockets via `hub.dropUser` (all of that user's sockets). Unread excludes own messages; `unreadMentions` joins `message_mentions` + the cursor.
- MEDIA: `attachments.message_id` is NULL until my send claims it (`uploaded_by` = author, ≤4, one txn) — that claim is what makes the draft servable. Channels pass `app.access.isMember`; a deleted message 404s, while my soft delete keeps the attachment row and file.
- STT: write `transcriptions_fts(text, attachment_id)`; I join via `attachments.message_id` and exclude `messages.deleted_at`, so a deleted note's transcript disappears from search.
- Client: the send response echoes `clientNonce`; frames carry none (protocol fixed). `after=` pages ascend oldest-first; `before=`/default descend. Member avatars are `/api/users/<id>/avatar` (AUTH).
## Friction / not verified
- A channel mention creates the mentioned user's membership row (cursor = previous max) so the mention is unread; editing a message to add a mention only flags existing members. FTS `UNINDEXED` integers are REAL (joins cast); `post_policy` is `everyone` for groups/DMs where it is meaningless. Not verified: the unique-retry with a second writer, browser rendering (W2).
## Deltas (follow-ups)
- Conversation avatars: `POST /conversations/:id/avatar` (multipart ≤5 MB, 20/h/user) is group-owner or channel-admin, checked **before bytes are read**; `putImage(buf,'avatar')` → `conversations.avatar_key` → previous key+thumb unlinked (415 `unsupported_media_type|unsupported_image`, 413 `payload_too_large`). `GET` the same path is `assertMember` (channels readable by every user), 404 when unset, `image/webp`, `nosniff`, `inline`, `private, max-age=31536000, immutable`; every summary's `avatarUrl` is `/api/conversations/<id>/avatar`. `test/chat/avatar.test.ts` (4) plus a live curl run; caveat: the URL is stable across replaces while the header is `immutable`, so a browser can pin a replaced avatar (AUTH's equivalent uses `private, no-cache`) — say the word and I switch or version the URL.
- Attachment transcription reads: every attachment in a message DTO (page, send, edit, reaction responses) carries `transcription: {status,text,language,confidence} | null`, joined by `attachment_id`; null for images/GIFs and when no row exists. Deleted messages never reach a DTO, so no state leaks (rows retained). Types `MessageView`/`MessageAttachment` live in `messages/service.ts`; frames carry the same objects but a client parsing with the shared schema strips the field. `test/chat` adds pending/done/failed and post-delete cases (suite 39/39).
- D-53 (`FR-12`): `createGroup` accepts `memberIds: []` (creator only, owner). `setMembers`: `add` is open to any member; `remove` is the group owner's alone — a site admin who is a member gets 403 like anyone, and `assertMember` still 404s outsiders (`D-30`); self-removal stays 409 → `/leave`. `promote` deleted from `SetMembersInput`, zod and the owner-count guard; `PATCH {promote}` is 400 `validation`; roles only come from creation or the admin transfer route.
- `leave` is async and returns `{kind,deleted}`, with no last-owner refusal. The last member's exit deletes the conversation row (cascades members, messages, mentions, reactions, attachments), then the plugin's callback unlinks each collected `storage_key` (+ thumb, + `avatar_key`) under `config.mediaDir` — `MediaStore` has no delete by design — and drops that user's sockets; a group with members left goes ownerless and still accepts sends/adds. `test/chat/membership.test.ts` (5): solo group, member add, member/site-admin removal 403 / owner 200 / non-member-admin 404 / self 409, `promote` 400, last-member delete drops rows + files, ownerless group works.
- D-54 admin metadata: `GET /admin/conversations` (requireAdmin) returns every group and channel as `{id,kind,name,owner|null,members[{id,handle,displayName,role}],createdAt,isArchived,postPolicy,messageCount}` — no message text, and `messageCount` excludes soft-deleted rows; `PATCH /admin/conversations/:id/owner {userId}` transfers ownership (target must be a member; exactly one owner afterwards; DMs 400 `not_supported`). `test/chat/admin.test.ts` (3): non-admin 403 on both, payload contains no message content, transfer moves the removal right.
- Notes-to-self (`D-36`, `FR-44`): `003_self_conversations.sql` rebuilds `conversations` (CHECK adds `self`) inside the runner's FK-enforced transaction by snapshotting members, messages, mentions, attachments, transcriptions and reactions into temp tables and restoring them after the new table takes the name — ids, sequences and FTS rows survive, and a partial unique index on `(created_by) WHERE kind = 'self'` makes one-per-user a database invariant. `ensureSelfConversation` creates it lazily (sole owner), `GET /conversations/self` returns or creates it, `GET /conversations` pins it first, the summary is `kind:'self'`, `name:null`, `peer`=the owner, and `isSelf` flags it for hiding typing/recording; `leave`, `setMembers`, `transferOwner`, rename and avatar refuse it with 400 `not_supported`. `test/chat/self.test.ts` (5): concurrent create → one row/one member, summary + peer, pinned above newer activity, send/page/search inside, refusals 400. Suite 39/39, `tsc` clean; upgrade path exercised separately on a 002-state DB (every child table restored, `foreign_key_check` empty, cascade still removes a deleted group's children).
- Mention spans (`D-52`, `FR-43`): `006_mention_spans.sql` adds `message_mention_spans(message_id, user_id, start, length, PRIMARY KEY(message_id,start), both FKs ON DELETE CASCADE)`; `start` is the index of `@` in `body`, `length` includes it. Send and edit re-parse `(?:^|[^\w])@([a-z0-9_]{3,32})\b` (case-insensitive lookup, word boundary both sides), resolve active handles only, and replace spans + mention rows in one transaction; spans cover any active resolved user (a profile link) while `message_mentions` stays membership-scoped for unread. Every message DTO carries `mentionSpans` (empty array when none); soft delete drops the spans with the FTS row, and a hard delete (last-member leave) cascades via the FK.
- `test/chat/mention-spans.test.ts` (4): two mentions at exact offsets + the unread row, edit recomputes and removes stale spans, unknown/inactive/word-glued handles ignored (active non-member gets a span, no unread row), soft delete clears spans and a last-member leave cascades. Suite 39/39, `tsc` clean; `test/foundations/migrations.test.ts` passes with 006.
