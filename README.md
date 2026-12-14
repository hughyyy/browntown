# BrownTown

Self-hosted, lightweight chat for one private group: direct messages, group chats and
channels, with text, emoji, images, GIFs and voice notes — voice notes transcribed
automatically and transcriptions shown the way each reader prefers.

Status: **decisions settled** (2026-12-14). No application code yet; the next milestone
is the walking skeleton (M1 in `docs/02-architecture.md`).

Every product decision is closed: `docs/00-decisions.md` (`D-01` … `D-34`).

## Where things are

| File | What it holds |
|------|---------------|
| `docs/01-requirements.md` | Functional and non-functional requirements, `FR-*` / `NFR-*` |
| `docs/02-architecture.md` | Settled system shape, data model, protocol, milestones |
| `docs/03-hosting.md` | The Linode host as observed, and the deployment idiom it already runs |
| `docs/00-decisions.md` | Decision log — all 34 settled (`D-01` … `D-34`), no open product questions |
| `CONTEXT.md` | Domain vocabulary — read this before naming anything |

## Running

Nothing to run yet. The first milestone is the walking skeleton described in
`docs/02-architecture.md` §9; its run instructions land here when it exists.

## Placement

`04-web-ui/browntown` per `/mnt/vmshare/LAYOUT.md`: a web app that ships code.
