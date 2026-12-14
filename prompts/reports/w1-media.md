# W1-D — MEDIA

## Landed
- `media/{uploads,serve,transcode,attachments,gif-url,transcriptions,viewer}.ts`, `media/storage.ts` (now with `putFile`/`thumbKeyOf`), `gifs/provider.ts`, `plugins/{media,gifs}.ts`, `test/media/**` — 36 tests.
- Auth is AUTH's: both plugins install `originGuard` + `requireUser` as hooks and handlers read `caller(request)`. `media/viewer.ts` is only `rateLimitKey`, built on `auth/cookie.readSessionToken` + `sessions/service.hashSessionToken`.
- `GET /media/avatar/:key` is **deleted**; avatars are `GET /api/users/:id/avatar` (AUTH, `cache-control: private, no-cache`).

## Endpoints
| Method | Path | Auth | Answer |
|---|---|---|---|
| POST | `/api/uploads` | session + Origin | 201 `{id,kind,mime,bytes,width,height,durationMs,url}`; `kind` = `image\|gif\|voice` |
| POST | `/api/uploads/gif-url` | session + Origin | 201 same shape, `kind=gif`; `{url}` https ≤10 MB, ≤3 redirects, 10 s, DNS pinned |
| GET | `/media/:id[?size=thumb]` | member of the message's conversation | 200/206, `private, max-age=31536000, immutable`, `nosniff`, `inline`, `Range`; 401/404. `size=thumb` = the 320 px variant, same authz/headers; 404 for a voice note or a missing thumb, 400 for any other value |
| POST | `/api/attachments/:id/transcription/retry` | conversation member | 200 `{attachmentId,status:"pending",attempts:0}`; 409 unless `failed` |
| GET | `/api/gifs/search?q=&cursor=` | session | Klipy page `{items,next,attribution}`; empty `q` = trending; 503 `gif_search_unavailable` |
Uploads 20/h/user, GIF search 30/min/user. Request field `kind` is `photo|gif|voice`; the stored/wire kind is `image|gif|voice`.

## Storage layout (`MEDIA_DIR`)
`<yyyymm>/<uuid>.webp` photo/GIF main + `<uuid>.thumb.webp` (320 px) via `putImage`; `<yyyymm>/<uuid>.ogg` voice via `putFile(ogg,"ogg","audio/ogg")` (mono Opus 32 kbit/s, raw upload deleted). Temp files only in `MEDIA_DIR/../tmp/<uuid>.upload|.ogg`, removed in a `finally`. `storage_key` never leaves the server; the API exposes `/media/<id>[?size=thumb]`.

## Rows inserted (curl run)
`users` 1 alice (admin) / 2 bob / 3 carol; one `sessions` row each (`token_hash` = SHA-256 of `token-<handle>`); `conversations` 1 `('group','Lunch')`; `conversation_members` (1,alice,owner) (1,bob,member).
`attachments` 1 = `image`,`202612/1fb5….webp`,626 B,640×480,`uploaded_by`=1; 2 = `voice`,`202612/4b60….ogg`,11380 B,`duration_ms`=2008. Both `message_id` NULL from the route, then claimed by hand (`messages` 1, `UPDATE SET message_id`). `transcriptions` (2,'pending',0). Bob's `avatar_key` was set to attachment 1's key to check AUTH's avatar route.

## Verify
`npx tsc -p tsconfig.server.json --noEmit` → no output. `node --import tsx --test test/media/*.test.ts` → `tests 36 / pass 36 / fail 0` (8 s).
```
POST /api/uploads (kind=photo, 5.7 kB PNG) -> 201 {"id":1,...,"url":"/media/1"}
GET /media/1 bob -> 200 image/webp, nosniff, private+immutable, inline, 626 B, cmp-identical to the file
GET /media/1?size=thumb bob -> 200, 216 B, byte-identical to the stored .thumb.webp   carol -> 404   ?size=full -> 400
GET /media/1?size=thumb Range: bytes=0-7 -> 206 content-range: bytes 0-7/216
GET /media/1 carol -> 404; no cookie -> 401; Range 0-15 -> 206; soft-deleted message -> 404 (member+author)
POST /api/uploads (kind=voice, 2 s webm) -> 201 audio/ogg durationMs 2008; data/tmp empty; .ogg in the month bucket
GET /api/users/2/avatar carol -> 200 image/webp 626 B (AUTH); /media/avatar/<key> -> 404 (route removed)
POST /api/uploads/gif-url with Origin: https://evil.example -> 403 {"code":"origin_mismatch"} (AUTH guard)
GET /api/gifs/search?q=cat (no KLIPY_API_KEY) -> 503 {"code":"gif_search_unavailable"}
downloadGif("https://static.klipy.com/…/p30ORxL1.gif") live -> image/gif, 2 614 179 B, GIF89a (pinned TLS transport)
```

## Downstream must know
- Thumbnails are served: `<img src="/media/<id>?size=thumb">` under the same cookie and authz as the full image; no `thumb_key` column exists, the key is derived (`MediaStore.thumbKeyOf`). Voice notes have none (404).
- **CSP**: `app.ts` `img-src` is `'self' data: blob:`. GIF-picker previews load `static.klipy.com`; add `https://static.klipy.com https://static1.klipy.com https://static2.klipy.com` (I may not edit `app.ts`). Do **not** proxy those images: Klipy's integration requirements forbid server-side media caching.
- Klipy requirement 3 ("send requests from the end-user client") still conflicts with D-27's server-side proxy; needs their written approval (developers@klipy.com) or a decision change.
- HEIC/HEIF are refused: this sharp build exposes only `.avif` under heif. FR-17's HEIC needs libheif-enabled sharp plus the `PHOTO_MIME` entry.
- Drafts: an attachment with `message_id IS NULL` 404s from `/media/:id`; CHAT-SERVER claims with `uploaded_by = author` in the send transaction.
- STT worker: claim `transcriptions.status='pending'`; the retry route clears `error`, `started_at`, `finished_at`, resets `attempts=0`. Nothing broadcasts `transcription.updated` on retry — the client must refetch.
- `gif-url` resolves every A/AAAA answer and refuses the download if **any** is private/loopback/link-local/unique-local/reserved, then pins the socket with a custom `lookup` (cert + SNI still by hostname). Redirects are re-resolved and re-checked. A DNS answer list with one public and one private address is refused.

## Delta (second pass)
- `MediaStore.putFile(buffer, ext, mime)` + `thumbKeyOf(key)` added to `media/storage.ts`; `uploads.ts` stores voice through it and no longer duplicates the month-bucket layout or `mkdir`.
- Auth duplication removed: media/gifs hooks are AUTH's, `request.user` comes from `sessions/service.resolveSession`, and the sliding touch/`Set-Cookie` is AUTH's. My own sha256/session query is gone.
- Tests updated: avatar test and the route-level `gif-url` happy path deleted with their routes/transport; `?size=thumb` (member 200, outsider 404, voice 404, missing file 404, 206, 400) and resolver-stub rebinding rejection (9 address shapes, incl. mixed public+private; transport never called) added.
- The default transport is `https.request` (Node's `lookup` is called with `all:true`, hence the array branch), so the live GIF download above is the end-to-end proof of pinning; the redirect/size/type tests drive it through an injected transport.

Not verified: a live Klipy search (no key), HEIC, ffmpeg inside the Docker image, and an actual malicious DNS server (rebinding is proven with a stubbed resolver plus the pinned-socket code path). No git commands, no dependency changes, no edits under `auth/`, `users/`, `sessions/`, `cli/`.
