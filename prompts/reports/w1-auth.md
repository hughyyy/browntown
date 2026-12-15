# W1-A — AUTH: accounts, sessions, invites, profiles

## Landed
- `auth/password.ts` argon2id m=19456,t=2,p=1; 12–200 chars, no composition rules; decoy verify on unknown handles.
- `auth/invites.ts` 256-bit base64url code, SHA-256 at rest, 7 d, single use (claim inside the write txn); targeted or not, see the delta.
- `auth/guard.ts` + `auth/cookie.ts` `requireUser`/`requireAdmin`, Origin check on non-GET, cookie refresh on the 5-min slide.
- `sessions/` 256-bit token, SHA-256 stored, 30-day sliding, writes at most every 5 min (also stamps `last_seen_at`), list/revoke/revokeOthers, UA→device.
- `users/` handle/display/status/theme rules, escaped `LIKE` search (20 cap), profile mapping, replaced-avatar file deletion.
- `plugins/auth.ts` 15 routes; `cli/admin-create.ts` + `cli/create-admin.ts` (the path package.json names); `test/auth/` 95 tests.

## Routes (prefix `/api`)
| Method | Path | Auth | Body → response |
|---|---|---|---|
| POST | `/auth/login` | public, 10/15 min per handle+IP | `{handle,password}` → `{user}` + cookie |
| POST | `/auth/logout` | user | – → 204, cookie cleared |
| POST | `/invites/:code/accept` | public, 20/15 min per IP | `{handle?,password}` → `{user}` + cookie |
| POST | `/invites` | admin | – → 201 `{invite:{code,url,expiresAt}}` |
| GET | `/me`, `/sessions` | user | – → `{user}`, `{sessions}` |
| PATCH | `/me` | user | strict: displayName/statusText/theme/themeMode/transcriptMode → `{user}` |
| POST | `/me/password`, `/me/avatar` | user | `{currentPassword,newPassword}` → 204, others signed out; multipart ≤5 MB → `{user}` |
| GET | `/users?q=`, `/users/:id`, `/users/:id/avatar` | user | → `{users}` (20), `{user}`, webp |
| DELETE | `/sessions/:id` | user | – → 204, sockets dropped |

`user` = `{id,handle,displayName,avatarUrl,statusText,presence,lastSeenAt,isAdmin,createdAt,preferences:{theme,themeMode,transcriptMode}}`;
`avatarUrl` is `/api/users/<id>/avatar`, `preferences.theme` is `""` until chosen. Errors are `{error:{code,message}}` with codes
`invalid_credentials, unauthenticated, forbidden, invalid_invite, invalid_handle, invalid_display_name, invalid_status_text, invalid_theme,
invalid_password, handle_taken, unsupported_media_type, unsupported_image, payload_too_large, not_found, validation, rate_limited,
origin_mismatch`.

**Cookie** `bt_session`: raw token (only its SHA-256 is stored), `Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`, `Secure` in production.
**CLI** `npm run admin:create -- --handle <h> [--admin]` → URL on the last line; `--reset-password <h>` → reset URL; `--env-file`; exit 1 on duplicates/unknown handles. Reads `DATABASE_PATH`/`PUBLIC_ORIGIN` (loads `.env` or `deploy/.env` first, ambient wins).
**Extra routes** `/me/password` (FR-3/FR-39 need a caller for `revokeOthers`) and `/users/:id/avatar` (FR-5) are not in the W0 table; invites live in `auth/invites.ts` (my ownership is `auth/**`, not `invites/**`).

## Downstream must know
- `app.addHook("onRequest", originGuard)` + `preHandler: requireUser`; `request.user` is declared in `auth/guard.ts` — don't redeclare.
- Revoking emits `{t:"session.revoked"}` then drops that session's sockets. Presence here is online/offline only; `away` is REALTIME's.
- SPA needs `/invite/<code>` and must POST it to `/api/invites/:code/accept`. That route logs at `warn` so the code never reaches the access log (verified).
- Login limit counts successes too — deliberate, per the dispatch wording.

## Not verified / caveats
- `npm test` and `npm run build` not run (dispatch). A concurrent REALTIME edit briefly broke the project typecheck; clean now.
- `admin:create` needs tsx + `src/`: run it from the host checkout, not `docker compose exec` (the image has only `dist/`).
- `test/auth/support.ts` matches the suite glob and runs as a file with no tests; `cli.test.ts` changes cwd/env in-process.

## Delta — targeted invites (2026-12-14, defect fix)
- Schema: `invites.user_id INTEGER REFERENCES users(id) ON DELETE CASCADE` (nullable), added to
  `001_init.sql`; `user_version` stays 1, so a pre-existing dev DB must be recreated (none existed here).
- `mintInvite(db, {createdBy, userId?})`. The `reset.<handle>.<secret>` code shape is gone: every code is
  a bare 43-char secret and the target is the column — a URL printed before this change is invalid.
- `admin:create --handle X` creates X with an unusable password and mints a targeted invite for X;
  `--reset-password X` mints the same targeted invite. `POST /invites` stays untargeted.
- Accept: targeted → any supplied handle ignored, password set, account reactivated, its other sessions
  revoked (`FR-39`) and their sockets dropped, then a fresh session; untargeted → account created as before.
- Tests (`test/auth/cli.test.ts`, `invite.test.ts`): the real command's printed URL signs in the account
  it created (one user, no second), untargeted creates exactly one, targeted ignores a handle, activates,
  resets, rejects used/expired, and a reset keeps the account count at one.
- Proof, fresh DB, live server: CLI → `users` = `1|ada|1|1`; accept with `handle:"second_ada"` → 200,
  `user={id:1,handle:"ada",isAdmin:true}`; `users` still one row; login `ada` → 200; reuse → 400.

## Outputs
`npx tsc -p tsconfig.server.json --noEmit` → no output, exit 0.
`node --import tsx --test test/auth/**` → `tests 95 / pass 95 / fail 0 / duration_ms 5094`.

```
login wrong password   → 401 {"error":{"code":"invalid_credentials","message":"Wrong handle or password."}}
login right password   → 200 set-cookie: bt_session=<43 chars>; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax
GET /api/me + cookie   → 200 {"user":{"id":2,"handle":"grace",…,"preferences":{"theme":"","themeMode":"system","transcriptMode":"on-play"}}}
DELETE /api/sessions/2 → 204 set-cookie: bt_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax
GET /api/me + same    → 401 {"error":{"code":"unauthenticated","message":"Sign in to continue."}}
POST cross-origin     → 403 {"error":{"code":"origin_mismatch","message":"Cross-origin request refused."}}
NODE_ENV=production   → set-cookie: bt_session=…; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax
```

## Delta — QR device pairing (2026-12-14, D-35 / FR-41)
- Migration `002_pairing.sql` (as named): `pairing_requests` + `idx_pairing_requests_user`; code and
  device secret are SHA-256 at rest; the 2-minute window covers open → approve → claim.
- `auth/pairing.ts`: 5 codes/hour/user counted from rows (survives restart); a new code denies the live
  one; `open` records UA, label and masked IP exactly once; status/claim authenticate with
  `x-pairing-secret` (a header, so no secret in a URL).
- Routes, all `logLevel: "warn"` (the code is in the URL): `POST /pairing` → 201 `{code,url,expiresAt}`
  with `url = ${PUBLIC_ORIGIN}/pair/<code>`; `POST /pairing/:code/open` → `{deviceSecret,expiresAt}`;
  `GET /pairing/:code/status` → `{status,expiresAt}`; `GET /pairing/:code` → `{status,expiresAt,requester}`;
  `POST /pairing/:code/approve|deny` → `{status}`; `POST /pairing/:code/claim` → `{user}` + `bt_session`.
- Status union is `pending|approved|denied|claimed|expired`: `claimed` is exposed because the desktop poll
  must show success (the device stops polling after claiming); `expired` is derived, never stored.
  `requester` is null before the first open; `requestedAt` is the code's creation time (no open column).
- Choices: any second `open` is 409 — a UA cannot prove "same device" and re-issuing the secret would hand
  the pairing to whoever asks second; `deny` also cancels an `approved` request; `approve` only from
  `pending`; a replaced code becomes `denied`, so the hourly cap counts every minted code.
- Tests (`test/auth/pairing.test.ts`, 10): happy path with the session listed and revocable, expiry at
  open/approve/claim, second open, missing/wrong secret, deny, double claim, claim-before-approve,
  replace + hourly cap, ownership 404s, `maskIp` IPv4/IPv6.
- Live: open → second device 409 → desktop `pending`, `"Safari on iPhone"`, `127.0.0.x` → approve → claim
  set `bt_session … HttpOnly` → `/api/sessions` lists `Safari on iPhone` → status `claimed` → re-claim 409.
- The foundations migration test now derives the version from the directory (`MIGRATION_COUNT`), so the
  extra migrations are accounted for; it passes with 001–004 present.

## Delta — onboarding + handle changes (2026-12-14, FR-42 / FR-43, D-37 / D-38)
- `004_profile_onboarding.sql`: `users.onboarded_at`, `users.handle_changed_at`, `handle_reservations`
  (`handle` PK, `user_id` FK, `reserved_until`). Applied after 003; the set is contiguous 001–004.
- `MeProfile.needsProfile` (`onboarded_at IS NULL`) is on every `/me`-shaped payload; `POST /me/onboarded`
  → 204 and stamps once — a second call keeps the first timestamp.
- `POST /me/handle {handle}` → `{user}`. Order: validate (400 `invalid_handle`) → same handle is a no-op
  200 → 48 h cooldown (429 `handle_cooldown`, `retryAfter` in seconds in the body **and** in `Retry-After`)
  → a live account or someone else's unexpired reservation (409 `handle_taken`). Success updates the row,
  reserves the old handle for 72 h and clears the caller's own reservation on the name taken back, in one
  transaction.
- `PATCH /admin/users/:id/handle` (requireAdmin) → `{user}` (PublicUser): no cooldown, no reservation, still
  409 on a live handle; leaves `handle_changed_at` alone and does not reserve the name given up.
- Notes: your own reservations never block you; deactivated accounts keep their row, so their handles stay
  unavailable; reservation rows are kept after expiry (the check compares the clock, no sweeper).
- Tests (`onboarding.test.ts` 3, `handle.test.ts` 9): needsProfile flip + idempotent stamp, cooldown
  body/header, reserved-409 then expiry, own-handle no-op, invalid handle, admin override including the
  reservation and cooldown bypass and the live-handle 409, plus injected-clock boundary tests at 48 h/72 h.
- Live: `needsProfile` true→false, `ada`→`ada_k` with a 72 h reservation row, immediate retry 429
  (`retryAfter:172800`, `Retry-After: 172800`), admin rename 200 past the cooldown, onto `grace` 409.

## Delta — provider registry (2026-12-14, FR-52a, D-44 / D-50)
- `005_providers.sql`: `provider_settings(provider PK, token_ciphertext, key_id, updated_at)` and
  `function_settings(function PK, provider, model, voice, updated_at)`.
- `providers/crypto.ts`: AES-256-GCM, envelope `v1:<keyId>:<iv>:<tag>:<ciphertext>` (base64url parts, 12-byte
  IV), `keyId` = first 8 hex chars of the key. `TokenKeyError` (missing/malformed key) is distinct from
  `TokenCipherError` (wrong key id, corrupt envelope, failed GCM authentication); no message carries a token or
  the key.
- `config.ts`: `TOKEN_ENC_KEY` optional (64 hex chars), exposed as `config.tokenEncKey`; a malformed value is a
  config error at boot. `deploy/.env` must set it (`D-50`); `.env.example` is foundation-owned and not updated.
- `providers/service.ts` reads both tables. Defaults: transcription `local`/`small` (`D-25`), agents `xai`,
  tts `local` (`D-40`), gifs `klipy` (`D-27`), web_search `scrappey`; a stored row wins entirely.
- Routes (admin; the lists are bare arrays, as specified): `GET /api/admin/providers` → `ProviderStatus[]`
  (decrypts only for `last4`; null when the key is absent or a row is unreadable), `PUT …/:provider {token}` →
  `ProviderStatus` (400 `invalid_provider`, 503 `token_encryption_unavailable` without the key),
  `DELETE …/:provider` → 204, `GET /api/admin/functions` → `FunctionSetting[]` (all five, defaults merged),
  `PUT …/:function {provider, model?, voice?}` (provider may be `local`) → `FunctionSetting`
  (400 `invalid_function` / `invalid_provider`).
- Notes: tokens shorter than 8 characters report `last4: null` (a short secret is never partly echoed);
  `key_id` sits beside each envelope for rotation; the only read-path decryption is the 4-char mask.
- Tests (`providers.test.ts`, 10): round-trip + fresh IV, tamper/tag/wrong-key/corrupt-envelope, missing and
  malformed key, masked list never containing the token, envelope and `key_id` at rest, unreadable row → null,
  unknown provider 400, member 403 / anonymous 401 on all five routes, 503 write without the key, function
  defaults + upsert + `local` + 400s, short-token masking, a foreign key cannot read.
- Live: 5 statuses → PUT xai (`last4: "ijkl"`) → list without the token, row `v1:01234567:…` → tts → xai/eve →
  merged function list → unknown provider/function 400.

## Delta — admin console server (2026-12-14, FR-52, D-49 / D-54)
- `007_admin_console.sql`: `invites.revoked_at` plus `admin_audit`. Revocation is a column, not a delete;
  `acceptInvite` and the claim `UPDATE` now also refuse `revoked_at IS NOT NULL`.
- `admin/audit.ts`: `appendAudit` (masked IP, JSON `detail`, never a secret) and `listAudit` (newest first,
  `before` = the previous page's last `at`).
- `admin/log-buffer.ts`: `logBuffer` keeps the last 500 pino JSON lines; any key matching
  token/secret/password/authorization becomes `[redacted]`; unparseable lines are dropped.
  `logBufferStream.write(line)` is ready for `app.ts` to add as a second pino destination.
- `admin/service.ts` + `admin/routes.ts`, registered from the `/api` plugin so `app.ts` is untouched:
  `GET /admin/users?q=&limit=`, `PATCH /admin/users/:id {isAdmin?,isActive?,handle?}`,
  `POST /admin/users/:id/reset-link` → `{url,expiresAt}`, `GET /admin/invites` (id = 12 hex of the hash),
  `DELETE /admin/invites/:id` (404 unknown, 409 `invite_used`, idempotent when already revoked),
  `GET /admin/audit?limit=&before=`, `GET /admin/export`, `GET /admin/logs?limit=`.
- Audit actions: `user.promote|demote|activate|deactivate|handle|reset_link`, `invite.create|revoke`,
  `provider.token.set|delete`, `function.set`. One row per changed field, in the same transaction as the
  change, so a refused mutation leaves no row (self-deactivation → 400 `cannot_deactivate_self`).
- `users.kind` belongs to the agents worker: until that migration lands, the console reports `person`
  (one `pragma_table_info` probe per list). No agents are created here.
- `GET /admin/export` → `{exportedAt, users, invites, conversations, providers, functions}` with no hashes,
  no token/ciphertext and no message bodies; the test walks every key against /password|secret|token|ciphertext/i.
- Tests (`admin-console.test.ts`, 9): list/kind/`q`/limit, per-field audit rows with actor/target/ip,
  self-deactivation refused with no audit, reset link → redeem → login, invite list + revoke + refused
  redemption, audit ordering/pagination with explicit timestamps, export assertions, log redaction through
  the stream, 403/401 on all eight routes.
- Live: users list → invite mint → revoke 204 → list shows `revokedAt` → the code is refused 400 → audit
  newest-first (`invite.revoke`, `invite.create`) with `127.0.0.x`. `GET /admin/logs` is empty until
  `app.ts` wires `logBufferStream`.

## Delta — read-aloud TTS server (2026-12-15, FR-46 / FR-47, D-40 / D-47 / D-50)
- `010_tts.sql`: `users.tts_voice TEXT` (a provider voice id; NULL = provider default),
  `users.autoplay_voice INTEGER NOT NULL DEFAULT 1 CHECK (0,1)` (the `D-39` toggle), and
  `user_features(user_id, feature, enabled_at, PK(user_id, feature))` with `ON DELETE CASCADE`.
  Applied on a fresh DB at `user_version 10`; CHECK, PK and cascade exercised.
- `src/server/tts/provider.ts`: reads the registry's `tts` row per call (`NFR-14`). `local` → no
  server voice (the browser engine, `D-40`); `xai` → `POST ${XAI_BASE_URL:-https://api.x.ai/v1}/audio/speech`
  with `{model, voice, input, response_format:'mp3'}`, `authorization: Bearer` from
  `provider_settings('xai')` decrypted per call (`D-50`), 20 s `AbortSignal.timeout`, injected
  `fetch`, and a 26-id voice roster read from `GET /v1/tts/voices` on 2026-12-15 (default `eve`).
  `isConfigured()` is xAI-with-token; a missing token or `local` is `503 tts_unavailable`, and any
  non-2xx / network error / JSON body / empty body is `502 provider_failure`.
- `src/server/tts/service.ts`: the three gates, in order — entitlement (`tts_xai` row, or admin on
  itself per `D-40`), `conversations.assertMember` (404 exactly like a missing message, `D-30`), then
  the text cap of `TTS_TEXT_CAP = 2000` code points. A deleted message (`D-10`) and a body-less
  attachment message both refuse; the latter is `400 no_text` (the name this stream chose — not in
  the spec's list). Also the media-preferences read/write and the entitlement list/set, whose
  audit row (`user.feature_enable|disable`, target `@handle`, detail `{feature}`) is written in the
  same transaction and only when the state changed.
- `src/server/plugins/tts.ts` (default export, register with `prefix: "/api"`): `GET /tts/voices` →
  `{provider, entitled, voices:[{id,label}], defaultVoice}` (empty list + null default unless xAI and
  open; `local` reports `entitled: true` because it needs no gate); `POST /tts {messageId, voice?}` →
  `audio/mpeg`, `cache-control: private, no-store`, 30/h/user keyed `tts:user:<id>`; `GET`/`POST
  /me/media-preferences` `{ttsVoice?, autoplayVoice?}` → `{user, mediaPreferences}`;
  `GET`/`PUT /admin/users/:id/features` (admin-only) `{feature:'tts_xai', enabled}` → `{features}`.
  `app.ts` line: `await app.register(ttsPlugin, { prefix: "/api" });`.
- Decisions a downstream stream must know: `GET /api/me/media-preferences` was added (the prompt
  only listed POST) so a new device can hydrate the stored voice; `plugins/auth.ts`'s `/api/me` is
  outside this stream's write path so the profile response does not carry media prefs — the client
  (`src/client/session.ts`) already reads the root `mediaPreferences` from this route. The synth
  adapter follows the prompt's OpenAI-compatible body; xAI's native TTS surface as of 2026-12-15 is
  `POST /v1/tts {text, voice_id, language}` with no model, so `XAI_BASE_URL` must point at a
  compatible gateway if the native endpoint is substituted. The default model `grok-voice-latest` is
  the provider's current voice model and is overridable in the console function map. `XAI_BASE_URL`
  is read in `tts/provider.ts` because `config.ts` is foundation-owned.
- Tests (`test/auth/tts.test.ts`, 7): gate + admin self-enable + audit row + repeated-enable no-op +
  non-admin 403 + unknown feature 400 + close-the-gate 403; voices for `local` vs `xai`, stored voice
  becoming `defaultVoice`, no-token 503; preferences persist per account with partial patches, null
  clear and `invalid_voice` 400; text cap boundary 2000/2001 with no provider call when refused and
  `no_text`; hidden/missing/deleted message 404 with zero provider calls; 500 / thrown / JSON-200 /
  empty-200 all 502 plus a success asserting URL, Bearer, `AbortSignal` and the exact request body;
  30 renders then 429 `rate_limited` with the provider untouched. The only fake is `globalThis.fetch`
  (the provider boundary).
- Verified: `test/auth/*` + `test/foundations/migrations.test.ts` → 102 pass; `tsc -p
  tsconfig.server.json --noEmit` clean. Not verified: a live xAI call (no key in the workspace) and
  the browser-engine path (`FR-47` client work is chatui's).
