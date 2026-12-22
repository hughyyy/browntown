# AGENTS.md

BrownTown is a small self-hosted chat app for one private group (≤10 users) in production
at https://browntown.timetobrown.men, deployed from `main` to a shared Linode box behind an
existing Traefik edge.

## Entry points

1. `HANDOVER.md` — current state, code map, deploy pipeline, gotchas, next work.
2. `docs/01-requirements.md` — what the product must do (shipped `FR-*` and planned).
3. `docs/00-decisions.md` — settled decisions `D-01` … `D-66`; open `O-39`, `O-42`.
4. `docs/02-architecture.md` — the system shape; update it when a decision changes it.
5. `docs/09-miniapps.md` + `miniapps/README.md` — mini-app contract and builder guide.
6. `docs/11-extensions.md` — **extension/plugin architecture**; read this before adding anything.
7. `docs/03-hosting.md` — the host, its edge proxy, deploy, backups and probe.

## Extensions and plugins — the default way to add anything

- **A new feature is an extension**, not an edit to the core. Each extension is a folder
  `src/server/extensions/<id>/` exporting a descriptor (`id`, `name`, `description`,
  `version`, `dependsOn`, `plugin`, optional `onEnabledChange`, optional `surfaces`) plus its
  server logic, its client folder (`src/client/<id>/` or the owning feature folder) and its
  own forward-only migration (`db/migrations/NNN_<id>_*.sql`). One import line in
  `src/server/extensions/registry.ts` installs it.
- **Core is closed.** `auth/`, `users/`, `sessions/`, `conversations/`, `messages/`,
  `realtime/`, `media/`, `tokens/ledger.ts`, `observability/` and the infrastructure
  (`db.ts`, `config.ts`, `errors.ts`, `app.ts`) are not to be edited for a feature. Use
  the extension points: the action catalogue, governance settings, the event helper
  (`emitEvent`), the token ledger functions, the WS hub, media storage, the provider
  registry and the mini-app bridge. If a core change is truly unavoidable, say why in the
  commit and the report, and record it in `docs/00-decisions.md`.
- **Extensions are admin-controlled.** They can be enabled and disabled from the admin
  console (Extensions page, `FR-75`…`FR-78`). Declare `dependsOn` truthfully: enabling
  requires every dependency enabled; disabling something other enabled extensions depend on
  warns and requires confirmation (`force`), which disables the dependents too. Keep the
  dependency graph acyclic.
- **A disabled extension is invisible and inert:** routes answer `404 extension_disabled`
  (the loader wraps them), background loops stop via `onEnabledChange`, client surfaces are
  gated by `GET /api/extensions`, and admin pages hide. Never let a feature half-work when
  its extension is off.
- **Prefer data over code:** add a catalogue entry, a setting key or a manifest before a new
  route; add a mini-app before a new core screen. Built-in mini-apps/games are extensions
  with a no-op plugin + `dependsOn: ["miniapps"]` so each can be switched off individually.
- **No cross-extension imports of internals.** An extension may depend on another only
  through the documented contract (paid service function, HTTP API, or a shared module in
  `src/shared/`), and it lists that extension in `dependsOn`.

## Conventions

- Docs: one topic per file, comparisons in tables, claims tagged `[V]` verified, `[I]`
  inference, `[?]` unknown, volatile facts carry an "as of" date.
- Code: TypeScript strict, no `any` in public surfaces; server modules named for the domain
  concept they own (see `CONTEXT.md`). Client is Vue 3 + Vite, theme tokens from
  `vuedemonde`.
- Server plugins: each area exports a default `FastifyPluginAsync` from
  `src/server/plugins/<name>.ts` and is registered in `src/server/app.ts` under `/api`.
  Auth via `requireUser`/`requireAdmin` from `src/server/auth/guard.ts`; writes guarded by the
  origin check; errors are `AppError` → `{error:{code,message}}`.
- Token changes go through `src/server/tokens/ledger.ts` (`spend`/`transfer`/`ensureDailyGrant`)
  inside a `db.transaction`, with a reason from its union — never a raw balance column.
- Events: `emitEvent(logger, "<event>", {fields})` with names listed in
  `src/server/observability/events.ts`; never log tokens, passwords, message bodies or raw IPs.
- Migrations are forward-only in `db/migrations/NNN_*.sql`; never edit a shipped migration.
- Commits: short imperative subject, body only when the *why* is not obvious. Commit on a
  branch when working in parallel worktrees; the orchestrator merges.

## Gates

- No feature lands without its requirement ID (`FR-*`) named in the commit.
- An answer that changes a decision updates `docs/00-decisions.md` in the same change.
- Media handling changes require an explicit check that every byte served is membership-checked.
- Mini-app work must keep the sandbox rules in `docs/09-miniapps.md` §9: no
  `allow-same-origin`, no cookies/tokens to apps, no message bodies, server-revalidated
  stakes and settlements, caps and idempotent settlement.
- New features land as an extension with its descriptor and `dependsOn`; core files stay
  untouched unless justified in the commit and the report. Admin toggles and dependency
  warnings must be honoured in the API and in the UI.
- Run `npx tsc -p tsconfig.server.json --noEmit` plus the relevant `node --import tsx --test`
  files; `npx vue-tsc -p tsconfig.client.json --noEmit` for client changes; the full gate
  (`scripts/verify.sh`) before merge and before push.
- Deploying is pushing to `main` (auto-deploy). `deploy/push.sh` is the manual fallback and
  must never delete host files (`deploy/.env`, `data/`).

## Do not invent scope

No threads, no federation, no E2E encryption, no mobile native app, no message bodies or
credentials to mini-apps, no real-money tokens, no server-run game engines for provably fair
play — unless a decision in `docs/00-decisions.md` says so. "While you're at it" work is out.
