# W1-A — AUTH: accounts, sessions, invites, profiles

## Landed
- `auth/password.ts` argon2id m=19456,t=2,p=1; 12–200 chars, no composition rules; decoy verify on unknown handles.
- `auth/invites.ts` 256-bit base64url code, SHA-256 at rest, 7 d, single use (claim inside the write txn); targeted or not, see the delta.
- `auth/guard.ts` + `auth/cookie.ts` `requireUser`/`requireAdmin`, Origin check on non-GET, cookie refresh on the 5-min slide.
- `sessions/` 256-bit token, SHA-256 stored, 30-day sliding, writes at most every 5 min (also stamps `last_seen_at`), list/revoke/revokeOthers, UA→device.
- `users/` handle/display/status/theme rules, escaped `LIKE` search (20 cap), profile mapping, replaced-avatar file deletion.
- `plugins/auth.ts` 15 routes; `cli/admin-create.ts` + `cli/create-admin.ts` (the path package.json names); `test/auth/` 54 tests.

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
`node --import tsx --test test/auth/**` → `tests 54 / pass 54 / fail 0 / duration_ms 4865`.

```
login wrong password   → 401 {"error":{"code":"invalid_credentials","message":"Wrong handle or password."}}
login right password   → 200 set-cookie: bt_session=<43 chars>; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax
GET /api/me + cookie   → 200 {"user":{"id":2,"handle":"grace",…,"preferences":{"theme":"","themeMode":"system","transcriptMode":"on-play"}}}
DELETE /api/sessions/2 → 204 set-cookie: bt_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax
GET /api/me + same    → 401 {"error":{"code":"unauthenticated","message":"Sign in to continue."}}
POST cross-origin     → 403 {"error":{"code":"origin_mismatch","message":"Cross-origin request refused."}}
NODE_ENV=production   → set-cookie: bt_session=…; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax
```
