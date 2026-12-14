# AGENTS.md

BrownTown is a small self-hosted chat app for one private group (≤10 users), deployed to
a shared Linode box behind an existing Traefik edge.

## Entry points

1. `docs/01-requirements.md` — what the product must do.
2. `docs/00-decisions.md` — the settled decisions (`D-01` … `D-34`); nothing is open.
3. `docs/02-architecture.md` — the settled shape; update it when a decision changes it.
4. `docs/03-hosting.md` — the host, its edge proxy and its conventions.

## Conventions

- Docs: one topic per file, comparisons in tables, claims tagged `[V]` verified,
  `[I]` inference, `[?]` unknown, volatile facts carry an "as of" date.
- Code: TypeScript, no `any` in public surfaces; server modules named for the domain
  concept they own. Frontend uses Vue 3 + Vite (same shape as `04-web-ui/ping`).
- Commits: short imperative subject, body only when the *why* is not obvious.
- Tests: `npm test` (once code exists). Pure logic tested directly; HTTP and WebSocket
  behaviour tested through the running server, not mocked transports.

## Gates

- No feature lands without its requirement ID (`FR-*`) named in the commit or PR.
- An answer that changes a decision updates `docs/00-decisions.md` in the same change.
- Media handling changes (upload, transcode, serve) require an explicit check of the
  authorization path: every byte served must be checked against conversation membership.

## Do not invent scope

No threads, no federation, no E2E encryption, no bot platform, no mobile native app
unless a decision in `docs/00-decisions.md` says so. "While you're at it" work is out.
