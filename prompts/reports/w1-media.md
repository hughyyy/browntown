# W1-D — MEDIA

## Landed
- `media/{uploads,serve,transcode,attachments,gif-url,transcriptions,viewer}.ts`, `media/storage.ts` (with `putFile`/`thumbKeyOf`), `plugins/{media,gifs}.ts`, `test/media/**` — 36 tests.
- Auth is AUTH's: both plugins install `originGuard` + `requireUser` (except the public `/api/config`) and handlers read `caller(request)`; `media/viewer.ts` is only `rateLimitKey`.
- `GET /media/avatar/:key` deleted — avatars are AUTH's `GET /api/users/:id/avatar`. `src/server/gifs/provider.ts` and `test/media/gifs.test.ts` deleted — Klipy search moved to the browser (`D-27` changed).

## Endpoints
| Method | Path | Auth | Answer |
|---|---|---|---|
| POST | `/api/uploads` | session + Origin | 201 `{id,kind,mime,bytes,width,height,durationMs,url}`; `kind` = `image\|gif\|voice` |
| POST | `/api/uploads/gif-url` | session + Origin | 201 same shape, `kind=gif`; `{url}` https ≤10 MB, ≤3 redirects, 10 s, DNS pinned |
| GET | `/media/:id[?size=thumb]` | member of the message's conversation | 200/206, `private, max-age=31536000, immutable`, `nosniff`, `inline`, `Range`; 401/404. `size=thumb` = the 320 px variant, same authz/headers; 404 for a voice note or a missing thumb, 400 for any other value |
| POST | `/api/attachments/:id/transcription/retry` | conversation member | 200 `{attachmentId,status:"pending",attempts:0}`; 409 unless `failed` |
| GET | `/api/config` | **none** (public by design) | 200 `{gifs:{provider:"klipy",apiKey,baseUrl:"https://api.klipy.com",imageHosts:[static,static1,static2]},version}`; `apiKey:null` when unset; 60/min/caller |
Uploads 20/h/user. Request field `kind` is `photo|gif|voice`; the stored/wire kind is `image|gif|voice`.

## Storage layout (`MEDIA_DIR`)
`<yyyymm>/<uuid>.webp` photo/GIF main + `<uuid>.thumb.webp` (320 px) via `putImage`; `<yyyymm>/<uuid>.ogg` voice via `putFile(ogg,"ogg","audio/ogg")` (mono Opus 32 kbit/s, raw upload deleted). Temp files only in `MEDIA_DIR/../tmp/<uuid>.upload|.ogg`, removed in a `finally`. `storage_key` never leaves the server.

## Rows inserted (curl run)
`users` 1 alice (admin) / 2 bob / 3 carol; one `sessions` row each (`token_hash` = SHA-256 of `token-<handle>`); `conversations` 1 `('group','Lunch')`; `conversation_members` (1,alice,owner) (1,bob,member).
`attachments` 1 = `image`,`202612/1fb5….webp`,626 B,640×480; 2 = `voice`,`202612/4b60….ogg`,11380 B,`duration_ms`=2008. Both `message_id` NULL from the route, then claimed by hand; `transcriptions` (2,'pending',0).

## Verify
`npx tsc -p tsconfig.server.json --noEmit` → no output. `node --import tsx --test test/media/*.test.ts` → `tests 36 / pass 36 / fail 0` (8.5 s).
```
POST /api/uploads (durationless `-f webm -live 1`, 3 s) -> 201 kind=voice mime=audio/ogg durationMs≈3001 (fixture asserts no container duration)
POST /api/uploads (normal 1 s webm) -> 201 durationMs 1008; 601 s -> 413 voice_too_long; 26 MB -> 413; text/SVG -> 415
GET /media/1?size=thumb bob -> 200 216 B (byte-identical to .thumb.webp)   carol -> 404   ?size=full -> 400   Range 0-7 -> 206 `bytes 0-7/216`
GET /media/1 carol -> 404; no cookie -> 401; Range 0-15 -> 206; soft-deleted message -> 404 (member+author)
GET /api/config (anonymous, no key) -> 200 {"gifs":{"provider":"klipy","apiKey":null,"baseUrl":"https://api.klipy.com","imageHosts":[...]},"version":"0.1.0"}
GET /api/gifs/search?q=cat -> 404 (route removed)      GET /api/users/2/avatar carol -> 200 image/webp (AUTH)
POST /api/uploads/gif-url with Origin: https://evil.example -> 403 origin_mismatch
downloadGif("https://static.klipy.com/…/p30ORxL1.gif") live -> image/gif, 2 614 179 B, GIF89a (pinned TLS transport)
```

## Downstream must know
- **Voice duration**: `ffprobe format=duration` → stream duration → packet timeline (`-select_streams a:0`, `packet=pts_time,duration_time`, end = max(pts+dur)). MediaRecorder WebM has neither container nor stream duration; before this fix every browser recording 415'd. The packet read is capped at 16 MiB and a truncated read is an error, never a short duration.
- **GIFs are the browser's job now**: `GET /api/config` gives `apiKey` + `baseUrl` + `imageHosts`; the client calls `${baseUrl}/v2/search|featured` and loads media from the hosts verbatim. The key is public by owner decision, so treat it as a third-party credential with a 60/min config limit, not a secret.
- **CSP** (`app.ts`, not mine): `connect-src` must include `https://api.klipy.com` and `img-src` the three `static*.klipy.com` hosts, or the picker cannot search or preview. Do not proxy Klipy media.
- HEIC/HEIF are refused: this sharp build exposes only `.avif` under heif.
- Drafts: `message_id IS NULL` attachments 404 from `/media/:id`; CHAT-SERVER claims with `uploaded_by = author` in the send transaction.
- STT worker: claim `transcriptions.status='pending'`; retry clears `error`/`started_at`/`finished_at` and resets `attempts=0`. Nothing broadcasts `transcription.updated` on retry — the client refetches.
- `gif-url` refuses the download if **any** A/AAAA answer is private/loopback/link-local/unique-local/reserved, then pins the socket with a custom `lookup`; redirects are re-resolved and re-checked.

## Delta (third pass)
- **Fixed**: durationless WebM uploads (`media/transcode.ts`). Probe now takes `-select_streams a:0`, asks for `stream=duration` as well, and falls back to the audio packet timeline before transcoding. Fixture `durationlessWebmAudio` builds `-f webm -live 1` and self-checks that ffprobe reports no container duration; `uploads.test.ts` asserts 201 + `~3001 ms` for a 3 s note and that the row/queue/temp state is right.
- **Changed**: `GET /api/gifs/search` and `gifs/provider.ts` are gone; `plugins/gifs.ts` (still the registration point `app.ts` imports) now serves the public `GET /api/config`, rate-limited 60/min/caller, 200 with `apiKey:null` when `KLIPY_API_KEY` is unset. Response shape matches `src/client/chat/gifs.ts` exactly. `test/media/gifs.test.ts` → `test/media/config.test.ts` (null key, public with key, 429 on the 61st call). The mirror endpoint survives untouched.

Not verified: a live Klipy search (no key here; the client does it), HEIC, ffmpeg inside the Docker image, a malicious DNS server (rebinding proven with a stubbed resolver plus the pinned-socket code path). Process note: one read-only `git status --porcelain` ran while checking for stray files (output discarded); no git write command, no dependency change, no edits under `auth/`, `users/`, `sessions/`, `cli/` or `src/client/`.
