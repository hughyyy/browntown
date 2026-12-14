# Context block — BrownTown

Every dispatch prompt starts by reading this file. It states the shared facts and the
rules that keep six workers alive in one working tree.

## Environment

- Linux, 24 cores, ~21 GB RAM free. `node v24.21.0`, `npm 11.19.0`, `git`, `ffmpeg`,
  `ffprobe` present. Docker present; do not build images or touch any server.
- Repo: `/mnt/vmshare/04-web-ui/browntown` — git repo, branch `main`.
- npm registry reachable. `vuedemonde@0.2.1` is published and exports `theme.css`.
- The repo sits on a 950 GB mount with ~20 GB free. Never commit `node_modules`, `dist`
  or media. Keep artifacts small.

## Workspace rules

- One shared working tree. Other workers edit other directories at the same time.
- **Write only inside your owned paths.** Never edit `package.json`, `src/server/app.ts`,
  `src/shared/**`, `docs/**`, `prompts/**` or another stream's directory.
- **No git commands at all** (no add/commit/checkout/stash/clean/reset/restore). The
  orchestrator commits. A worker that runs git is killing its peers' work.
- Do not add or change dependencies; the foundation declares them all.
- Do not run project-wide builds or the full suite while peers work. Run
  `npx tsc -p tsconfig.server.json --noEmit` for types and your own targeted tests.
- Never touch the Linode host, DNS, Cloudflare, or the deployment.
- No new documentation unless the prompt asks for it.

## Project facts

- `docs/00-decisions.md` — D-01 … D-34, all settled.
- `docs/01-requirements.md` — the `FR-*` / `NFR-*` this code must satisfy.
- `docs/02-architecture.md` — data model, API, WS protocol, authz invariants.
- `CONTEXT.md` — the vocabulary; use these names in code, schema and UI.
- Stack: Node 24 + Fastify 5 + `better-sqlite3` (WAL) + Vue 3/Vite + `vuedemonde`.
- Commands: `npm run typecheck`, `npm test`, `npm run build`, `npm run dev:server` +
  `npm run dev:client`.
- Style: TypeScript strict, no `any` in exported surfaces, domain names from `CONTEXT.md`,
  boring over clever.

## Reporting

Write the report to the exact path the prompt names, ≤60 lines: what landed, what is
stubbed, what a downstream stream must know, and anything you could not verify. The
orchestrator reads the report, not your transcript.
