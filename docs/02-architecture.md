# 02 — Architecture

Settled 2026-12-14. Every choice below is backed by a `D-*` in
`docs/00-decisions.md`. The shape is deliberately boring: one service, one database, one
proxy that already exists.

## 1. Shape

```
browser (Vue 3 SPA)
   │  HTTPS + WSS, same origin
   ▼
Traefik edge (existing, on the host)          /etc/traefik/dynamic/browntown.yml
   │  http://browntown-app:3000
   ▼
app container (Node)  ── SQLite (WAL)  ── data/browntown.db
   │                  └─ media files   ── data/media/…
   ▼ shared volume (rw)
stt container (faster-whisper worker) ── claims jobs from SQLite, writes transcripts
```

One origin serves the SPA, the JSON API, `/media/*` and `/ws`. Cookies therefore flow to
every media request without signed URLs, and the edge needs a single route.

## 2. Runtime

| Element | Choice | Why |
|---------|--------|-----|
| Language | TypeScript, strict | One language across server and client; the workspace already runs TS everywhere |
| Server | Node 24 LTS + Fastify + `@fastify/websocket` | Mature WebSocket and multipart plugins, no framework novelty; matches the workstation's v24.21.0 |
| Database | SQLite via `better-sqlite3`, WAL, `synchronous=FULL` for message writes | Single box, single writer, ≤10 users; fsync before acknowledging a send |
| Validation | `zod` at every boundary | Request bodies, WS frames, upload metadata |
| Frontend | Vue 3 + Vite + Vue Router, `<script setup>`, no SSR | Same shape as `04-web-ui/ping`; the app is authenticated, so SEO is irrelevant |
| State | Small composables + one reactive store module | No Pinia unless state actually outgrows it |
| Styling | `vuedemonde`'s `theme.css` + `[data-theme]`, six pairs in the switcher | Own library, 24 themes, same convention as ping/WatchDog (`D-31`) |
| Media | `sharp` for images/thumbnails; `ffmpeg` for opus transcode + probing | Both are packaged in the app image |
| GIF search | Klipy behind a `GifProvider` adapter, key server-side | Provider choice stays reversible (`D-27`) |
| Speech | `faster-whisper` `small` int8 behind a `Transcriber` adapter | Local by default, hosted engine (e.g. xAI) later (`D-25`) |

## 3. Data model

Names match `CONTEXT.md`.

```sql
users(id, handle, display_name, password_hash, avatar_key, status_text,
      is_admin, is_active, created_at, last_seen_at)
sessions(id, user_id, token_hash, created_at, last_used_at, expires_at,
         revoked_at, user_agent)
invites(code_hash, user_id, created_by, created_at, expires_at, used_by, used_at)
pairing_requests(code_hash PK, user_id, created_at, expires_at, status, requester_ua,
                 requester_ip, device_label, device_secret_hash, decided_at, claimed_at)
conversations(id, kind, name, avatar_key, post_policy, is_archived,
              created_by, created_at)
conversation_members(conversation_id, user_id, role, joined_at,
                     last_read_message_id, muted_until)
messages(id, conversation_id, author_id, body, created_at, edited_at, deleted_at)
message_mentions(message_id, user_id)                   -- PK(message_id,user_id)
attachments(id, message_id, kind, storage_key, mime, bytes, width, height,
            duration_ms, created_at)                    -- kind ∈ image|gif|voice
transcriptions(attachment_id PK, status, text, language, engine, model,
               confidence, error, attempts, started_at, finished_at)
reactions(message_id, user_id, emoji, created_at)       -- PK(message_id,user_id,emoji)
presence_events(id, user_id, state, at)                -- rolling, pruned at 7 days
push_subscriptions(id, user_id, endpoint, keys, created_at)  -- v2
messages_fts(body)                                     -- FTS5, body + transcript text
```

Rules:

- `conversations.kind='dm'` rows have exactly two members and a deterministic pair key
  (`dm_key = min(user_id)||':'||max(user_id)`) so a pair can only ever have one DM.
- `messages.deleted_at` hides the message from every read path — chat, search, transcripts,
  media. The row, body and attachment files are **retained**; nothing in the product can
  reveal them (`D-10`, `D-30`).
- The FTS row is deleted on soft delete, so deleted text never returns in search.
- `attachments.storage_key` never leaves the server; the API exposes `/media/:id`.
- Session revocation is `revoked_at`, checked on every request and on every WS frame.
- All timestamps are integer epoch ms, UTC; never mix formats.

## 4. API surface (REST, JSON)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/auth/login` | handle + password → `bt_session` cookie (10/15 min per handle+IP) |
| POST | `/api/auth/logout` | revoke this session |
| POST | `/api/invites/:code/accept` | targeted: set that account's password; untargeted: create the account |
| POST | `/api/invites` | admin: mint an untargeted single-use invite |
| GET/PATCH | `/api/me` | profile + preferences (theme, themeMode, transcriptMode) |
| POST | `/api/me/password` | change own password, revoke every other session |
| POST | `/api/me/avatar` | multipart ≤5 MB → 256 px WebP |
| GET | `/api/users?q=` | directory search (FR-8), 20 results |
| GET | `/api/users/:id` | profile card with live presence (online/away/offline) |
| GET | `/api/users/:id/avatar` | account avatar for any signed-in user |
| GET | `/api/sessions` | own sessions: device, last used |
| DELETE | `/api/sessions/:id` | revoke a session; drops its sockets immediately |
| GET/POST | `/api/conversations` | list with unread + mention counts; create group/channel/DM |
| PATCH | `/api/conversations/:id` | rename, members, promote, post policy, archive |
| POST | `/api/conversations/:id/leave` | leave; last owner refused |
| POST/GET | `/api/conversations/:id/avatar` | owner/admin sets; members read |
| GET | `/api/channels` | directory (member or not), `?includeArchived=true` |
| GET | `/api/conversations/:id/messages` | page by id cursor (`before`/`after`/`limit`); opens a channel for read |
| POST | `/api/conversations/:id/messages` | send text and/or ≤4 claimed drafts; echoes `clientNonce` |
| PATCH/DELETE | `/api/messages/:id` | edit (author) / soft delete (author or admin) |
| POST | `/api/messages/:id/reactions` | toggle a reaction |
| GET | `/api/search` | FTS over message text ∪ transcripts, membership-joined, ≤50 |
| POST | `/api/uploads` | multipart `kind=photo\|gif\|voice` → draft attachment |
| POST | `/api/uploads/gif-url` | mirror one remote GIF (https, ≤10 MB, no private hosts) |
| GET | `/media/:id[?size=thumb]` | authorized bytes, `Range`, private immutable cache |
| POST | `/api/attachments/:id/transcription/retry` | re-enqueue a `failed` job |
| GET | `/api/gifs/search?q=` | Klipy search through the provider adapter |
| POST | `/api/pairing` | signed-in device mints a 2-minute single-use pairing code + URL |
| POST | `/api/pairing/:code/open` | the new device registers (UA/IP recorded once), gets `deviceSecret` |
| GET | `/api/pairing/:code/status` | the new device polls with `deviceSecret`: pending/approved/denied/expired |
| GET | `/api/pairing/:code` | owner polls the request: requester device name, masked IP, time |
| POST | `/api/pairing/:code/approve` · `/deny` | owner decision; approve enables a claim |
| POST | `/api/pairing/:code/claim` | single use, `deviceSecret` required → creates the phone session, sets the cookie |
| GET | `/ws` | WebSocket upgrade (session cookie, 401 before upgrade) |
| GET | `/healthz` | liveness + DB check |

Upload-then-reference keeps message sends atomic: bytes land first, the message row
commits with attachment ids in one transaction. Every non-GET checks `Origin` against
`PUBLIC_ORIGIN`; every read is membership-filtered in SQL, admins included.

## 5. Realtime protocol

`GET /ws` upgrades with the session cookie. Frames are JSON:

```jsonc
// server → client
{"t":"hello","userId":7,"serverTime":1734100000000}
{"t":"message.new","conversationId":12,"message":{...}}
{"t":"message.updated","conversationId":12,"message":{...}}
{"t":"message.deleted","conversationId":12,"messageId":991}
{"t":"transcription.updated","attachmentId":55,"status":"done","text":"…"}
{"t":"presence.changed","userId":7,"state":"away"}
{"t":"typing","conversationId":12,"userId":7,"until":1734100003000}
{"t":"read.updated","conversationId":12,"userId":7,"messageId":991}
{"t":"session.revoked","sessionId":3}

// client → server
{"t":"typing","conversationId":12}
{"t":"read","conversationId":12,"messageId":991}
{"t":"presence","state":"online"}   // page visibility / idle transitions
```

Rules:

- The server keeps a subscription set per socket (conversation ids); every broadcast is
  filtered through `conversation_members`, never by client-side filtering alone.
- Reconnect uses exponential backoff (1 s → 30 s) and then `GET /conversations/:id/messages?after=`
  to close the gap; a dropped socket never loses messages because history is REST.
- Typing and presence events are not persisted (presence transitions are, in
  `presence_events`, for the "last seen" line only).

## 6. Voice pipeline

```
MediaRecorder (audio/webm;codecs=opus, 48 kHz mono)
  → POST /api/uploads                      bytes stored, ffprobe → duration
  → message row commits                    "Transcribing…" state appears
  → transcriptions row (status=pending)
  → stt worker claims one job at a time
      ffmpeg -i in.webm -c:a libopus -b:a 32k out.ogg     (single copy served)
  → faster-whisper (model per O-5), language auto
  → transcriptions row (status=done, text)
  → WS "transcription.updated" to members of the conversation
```

- Raw upload is deleted after transcode; only the normalised `.ogg` is stored.
- Job claiming is a single `UPDATE … WHERE status='pending' RETURNING *` — safe with one
  worker and safe if a second is ever added.
- A failed job records the error and stays retryable by hand (FR-38).

## 7. Authorization invariants

1. Every message read goes through a membership join; there is no query that returns
   message bodies without one.
2. Media bytes are served only to members of the message's conversation; the response is
   `Cache-Control: private, max-age=31536000, immutable` (ids are unguessable UUIDs, but
   authorization is still enforced per request).
3. Editing and deleting are restricted to the author; deletion is additionally allowed
   for admins.
4. Channel history is readable by any registered user; the membership row (created when
   the channel is first opened) carries unread state and preferences, not access.
   Archived channels refuse new messages but stay readable.
5. A removed member's WS subscriptions are dropped in the same transaction as removal.
6. Admins have no extra read path: every admin request runs the same membership check as
   anyone else's (`D-30`). Shell and database access is documented break-glass.
7. A soft-deleted message is invisible to author, members, admins and search; its files
   stay on disk but no route serves them (`D-10`).

## 8. Security notes

| Concern | Position |
|---------|----------|
| Passwords | argon2id (`m=19456, t=2, p=1`), 12-char minimum, no composition rules |
| Sessions | 256-bit random token, SHA-256 stored, httpOnly + Secure + SameSite=Lax, 30-day sliding |
| CSRF | SameSite=Lax plus `Origin` check on all non-GET requests |
| Login abuse | 10 attempts / 15 min per handle + per IP, constant-time compare |
| Headers | CSP `default-src 'self'`, `nosniff`, `frame-ancestors 'none'`, HSTS |
| Uploads | magic-byte check, extension ignored, SVG rejected, images re-encoded |
| Rate limits | messages 30/min/user, uploads 20/hour/user, search 30/min/user |
| Admin access | none beyond ordinary membership; break-glass is shell/DB, documented (`D-30`) |
| Deletion | hidden from every read path; row, body and files retained (`D-10`) |
| Secrets | `.env` on the host (0600), never in git; no secret in the image |

## 9. Milestones

| # | Milestone | Definition of done |
|---|-----------|--------------------|
| M1 | Walking skeleton | Compose stack up on the host, Traefik route, login, one DM, WS delivery, `/healthz` green |
| M2 | Conversations | Groups, members, channel directory, unread counts, history pagination |
| M3 | Media | Image upload + thumbnail + lightbox, GIF, voice record/play, authorization tests |
| M4 | Transcription | STT worker, job queue, transcript UI with all three modes |
| M5 | Surface | Search, reactions, typing, edit/delete, themes, avatars, presence, admin screens |
| M6 | Hardening | Restore rehearsed from the workstation backup, health probe live, rate limits, CSP, accessibility pass, PWA install |

## 10. Remaining choices

Product decisions are closed in `docs/00-decisions.md`. What is left is implementation
detail with no product consequence: the alert webhook vendor, which six palette pairs the
switcher ships, PWA icons and branding, invite-link copy, and Klipy attribution wording.
