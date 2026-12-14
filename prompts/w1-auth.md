# Dispatch W1-A — AUTH: accounts, sessions, invites, profiles

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-22, D-23), `docs/01-requirements.md` §3 (FR-1…FR-9, FR-39) and `docs/02-architecture.md`
§4, §7, §8. You implement the whole account layer. No chat code.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~120k in / 30k out, 2–3 h
- Why this tier: password hashing, session lifetime, invite redemption and CSRF are the
  kind of boundary where a plausible mistake is a security bug
- Outputs: your paths + `prompts/reports/w1-auth.md`

## Target

Own exactly: `src/server/plugins/auth.ts`, `src/server/auth/**`, `src/server/users/**`,
`src/server/sessions/**`, `src/server/cli/**`, `test/auth/**`.

Everything else is read-only, including `src/server/app.ts`, `src/server/db.ts`,
`src/server/media/storage.ts`, `src/shared/**` and the other plugin stubs.

## Change

1. `auth/password.ts` — argon2id at `m=19456, t=2, p=1`, ≥12 chars, no composition rules,
   `verify` in constant time. Reject passwords over 200 chars.
2. `sessions/service.ts` — 256-bit random token, SHA-256 hash stored; `create(userId,
   userAgent)`, `validate(token)`, `touch(...)` (sliding 30 days, writing `last_used_at` at
   most once per 5 minutes), `list(userId)`, `revoke(id, userId)`, `revokeOthers(userId,
   keepId)`. Revoked or expired sessions never validate.
3. `invites/service.ts` — mint single-use invites (7-day expiry, code hashed with SHA-256),
   redeem atomically (mark used before returning), reject used/expired codes.
4. `users/service.ts` — create (handle rules: lowercase, 3–32 chars, `[a-z0-9_]`, unique),
   update display name (1–32), status message (≤140), theme/theme_mode/transcript_mode,
   avatar key; directory search by handle or display name (`LIKE`, 20 results, escape `%`).
5. Routes in `plugins/auth.ts` (all under `/api`): `POST /auth/login` (rate limited 10 per
   15 min per handle+IP, generic failure message), `POST /auth/logout`, `POST
   /invites/:code/accept` (public; sets handle+password, creates the first session),
   `GET /me`, `PATCH /me`, `POST /me/avatar` (multipart ≤5 MB → `storage.putImage(...,
   'avatar')`, old key deleted), `GET /users?q=` (authenticated), `GET /users/:id`,
   `GET /sessions`, `DELETE /sessions/:id`, `POST /invites` (admin only).
6. `auth/guard.ts` — a `requireUser` preHandler reading the `bt_session` cookie, attaching
   `request.user`, 401 `{error:{code:'unauthenticated'}}`; `requireAdmin`. Non-GET requests
   are rejected when `Origin` is present and does not match `PUBLIC_ORIGIN`.
7. `cli/admin-create.ts` — `npm run admin:create -- --handle <h> [--admin]` creates the
   account (random unusable password) and prints a one-time invite URL
   `${PUBLIC_ORIGIN}/invite/<code>`; `--reset-password <handle>` prints a reset invite.
   Exit non-zero with a clear message on duplicates. Same file must work against the
   configured `DATABASE_PATH`.
8. Tests (`node:test`, using `app.inject` and a temp DB): password hash/verify; invite is
   single-use; login rate limit trips; revoked session 401s; directory search case
   insensitivity; `PATCH /me` rejects another user's fields; origin check rejects a
   cross-origin POST; admin-only invite minting 403s for a member.

## Constraints

- Never log passwords, tokens or invite codes.
- No plaintext session tokens at rest; no secrets in code.
- Do not add WS handling; REALTIME binds sockets to sessions.
- Do not run the full suite or `npm run build`; `npx tsc -p tsconfig.server.json --noEmit`
  plus `node --import tsx --test test/auth/**` only.

## Acceptance

Report the pasted output of `npx tsc -p tsconfig.server.json --noEmit` and
`node --import tsx --test test/auth/**`, plus a manual `curl` transcript showing: login
failure 401, login success sets an httpOnly cookie, `GET /me` with the cookie 200, revoke
then `GET /me` 401. Write `prompts/reports/w1-auth.md` with the route table, the cookie
name/flags, the CLI usage, and what a downstream stream must know.
