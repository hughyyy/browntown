# Dispatch W1-D — MEDIA: uploads, media authorization, transcode, Klipy

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-24, D-27), `docs/01-requirements.md` (FR-17, FR-18, FR-19, FR-21, NFR-9) and
`docs/02-architecture.md` §4, §6, §7. You own every byte that enters or leaves the server.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~130k in / 32k out, 2–3 h
- Why this tier: `/media/:id` is the private-data boundary; an authz slip serves one
  group's photos to another, and the transcode path is where unvalidated input lands
- Outputs: your paths + `prompts/reports/w1-media.md`

## Target

Own exactly: `src/server/plugins/media.ts`, `src/server/plugins/gifs.ts`,
`src/server/media/**` except `storage.ts`, `src/server/gifs/**`, `test/media/**`.
Read-only: `app.ts`, `db.ts`, `shared/**`, `media/storage.ts` (use it), other plugins.

## Change

1. `media/uploads.ts`
   - `POST /api/uploads` (multipart): field `kind` ∈ `photo|gif|voice`, one file. Sniff
     with `file-type`; ignore the client's MIME and filename. Caps: photo/gif 25 MB, voice
     25 MB. Reject SVG, GIF-with-a-script-in-name tricks, and anything not
     `image/jpeg|png|webp|avif|gif` or `audio/*`.
   - photo → `storage.putImage(buf,'photo')`, insert `attachments(kind='image',
     uploaded_by, message_id NULL)`; gif → keep animation, store the original bytes plus
     thumb via `storage.putImage(buf,'gif')` and record `kind='gif'`.
   - voice → `ffprobe` for duration (reject > 600 s), `ffmpeg -i in -ac 1 -c:a libopus
     -b:a 32k out.ogg`, delete the raw upload, insert `attachments(kind='voice',
     duration_ms)`, and enqueue `transcriptions(attachment_id,status='pending')`.
   - Return `{id, kind, mime, bytes, width, height, durationMs, url}`.
2. `media/serve.ts` — `GET /media/:id`: look up the attachment, join through
   `messages → conversation_members` for the viewer; 404 for a non-member, a missing row,
   or an attachment whose message is soft-deleted. `Range` support, `Content-Type` from the
   row, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=31536000,
   immutable`, `Content-Disposition: inline` only for image/gif/voice. Avatars are not
   conversation-scoped: serve them from `GET /media/avatar/:key` to any authenticated user.
3. `media/transcode.ts` — thin wrappers over `ffprobe`/`ffmpeg` with timeouts (60 s) and a
   concurrency cap of 2; a failed transcode deletes the temp files and returns a typed
   error.
4. `gifs/provider.ts` — `GifProvider` interface (`search(q, cursor)`, `trending()`), a
   Klipy implementation using `KLIPY_API_KEY`, 5-minute in-memory cache, 5 s timeout, and
   a clear 503 `gif_search_unavailable` when the key is missing. `GET /api/gifs/search`
   proxies it; the key never reaches the client.
5. `media/gif-url.ts` + route `POST /api/uploads/gif-url {url}` — https only, ≤10 MB,
   max 3 redirects, 10 s timeout, magic-byte check, stored as a `gif` attachment owned by
   the caller.
6. `POST /api/attachments/:id/transcription/retry` — member of the conversation, status
   `failed` only, resets to `pending` and `attempts=0`.
7. Tests (`test/media/**`): text file rejected; SVG rejected; oversize rejected; a
   non-member gets 404 from `/media/:id`; a member gets bytes with the right headers and a
   206 for a range; a soft-deleted message's media 404s; `gif-url` refuses http and a
   non-image; the Klipy adapter maps a fake fetch response and caches it.

## Constraints

- Never trust client-supplied MIME, extension or dimensions.
- No temp files outside `data/tmp`; clean up on every error path.
- Do not modify `media/storage.ts`; propose changes in the report instead.
- Do not implement transcription; the STT worker owns the queue consumer.
- Targeted tests and `npx tsc -p tsconfig.server.json --noEmit` only.

## Acceptance

Paste typecheck + tests, and a `curl` transcript: upload a PNG → send it as a message via
CHAT-SERVER if available (otherwise insert the claim by hand) → member fetch 200 → second
user outside the conversation 404 → deleted message 404. Write
`prompts/reports/w1-media.md` with the endpoint table, storage layout, and the exact rows
you insert.
