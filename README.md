# BrownTown

Self-hosted, lightweight chat for one private group: direct messages, group chats and
channels, with text, emoji, images, GIFs and voice notes — voice notes transcribed
automatically and transcriptions shown the way each reader prefers.

Status: **foundation in place** (2026-12-14). Dependencies, schema, shared types and
protocol, app factory, image storage, realtime hub, Vue shell and deploy files exist;
every feature is a plugin stub owned by a stream. The next milestone is the walking
skeleton (M1 in `docs/02-architecture.md`).

Every product decision is closed: `docs/00-decisions.md` (`D-01` … `D-34`).

## Where things are

| File | What it holds |
|------|---------------|
| `docs/01-requirements.md` | Functional and non-functional requirements, `FR-*` / `NFR-*` |
| `docs/02-architecture.md` | Settled system shape, data model, protocol, milestones |
| `docs/03-hosting.md` | The Linode host as observed, and the deployment idiom it already runs |
| `docs/04-agents-and-providers.md` | Agents, read-aloud TTS and the provider/admin settings design (not built) |
| `docs/00-decisions.md` | Decision log — all 34 settled (`D-01` … `D-34`), no open product questions |
| `CONTEXT.md` | Domain vocabulary — read this before naming anything |

## Running

Requires Node 24 and npm 11.

```bash
npm install

npm run dev:server      # Fastify on http://127.0.0.1:3000 (tsx watch)
npm run dev:client      # Vite on http://127.0.0.1:5173, proxies /api, /media, /ws
```

The dev server needs no secrets: `PORT=3000`, `DATABASE_PATH=data/browntown.db` and
`MEDIA_DIR=data/media` are the defaults, and migrations run on start.

Production bundle:

```bash
npm run build           # dist/client/index.html + dist/server/index.js
NODE_ENV=production SESSION_SECRET="$(openssl rand -hex 32)" PUBLIC_ORIGIN=https://browntown.timetobrown.men npm start
```

`SESSION_SECRET` (≥32 characters) is required when `NODE_ENV=production`; the server
refuses to start without it. `.env.example` lists every variable.

Checks:

```bash
npm run typecheck       # tsc (server, shared, tests) + vue-tsc (client)
npm test                # node:test through tsx
```

Deploy: `deploy/deploy.sh` on the host (clean tree, sha-tagged image, compose up); the
Traefik route ships in `deploy/traefik/browntown.yml`.

First admin: `npm run admin:create` prints a one-time invite (implemented by the AUTH
stream; no seeded credentials, `D-18`).

## Placement

`04-web-ui/browntown` per `/mnt/vmshare/LAYOUT.md`: a web app that ships code.
