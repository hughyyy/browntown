# Changelog

All notable changes to BrownTown. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow semver once something is deployed.

## [Unreleased]

### Added

- 2026-12-22 — **Deep Fryer mini-app** (`miniapps/deepfry`, `docs/12-deepfry.md`, `FR-79`…`FR-85`)
  shipped: composer image drafts get a **Deep fry** action; the sandboxed fryer reproduces
  deepfriedmemes.com (5 sliders, JPEG before/after/both with 2-px edge tear and jittered
  quality, bulge tool on by default) and adds right-click per-node overrides whose controls
  fade to 35 % while adjusting; **Send to chat** returns the rendered JPEG to the composer
  draft. Framework additions: session launch `input` ≤1 KB (`ctx.launch`,
  host-materialised `imageDataUrl`/`imageMime`), `attach` permission + bridge method
  (image blob ≤8 MB → photo upload → draft swap → session complete), and
  `GET /api/uploads/:id/preview` for the uploader's own unclaimed draft.
- 2026-12-22 — Fixed mini-apps failing to load in their sandboxed iframes: `/miniapps/:id/*`
  HTML now sends `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN` (was Helmet's
  `DENY`), and bundles send `Access-Control-Allow-Origin: *` +
  `Cross-Origin-Resource-Policy: cross-origin` so module scripts/styles load from the
  opaque-origin iframe.

- 2026-12-22 — Deep Fry app specified (`docs/12-deepfry.md`, `FR-79`…`FR-85`, `NFR-22`,
  `D-69`/`D-70`): composer draft Deep fry action, built-in `deepfry` mini-app matching
  deepfriedmemes.com (5 sliders, JPEG before/after/both, bulge on by default) plus per-node
  bulge overrides in a fading popup, and framework launch-input/attach/preview additions.

- 2026-12-22 — Mini-app framework shipped (FR-64…FR-70, D-66/D-67): install/upload with
  manifest validation, sandboxed app serving with CSP, sessions, escrow + settlement
  (minting up to `maxPayout`), ordered actions, private state, storage, "Live now" strip,
  in-chat session panel with the host bridge, console Mini-apps page and developer harness.
  Three built-in trial games loaded by the built-in loader: roulette (FR-72), liar's dice
  (FR-73), slots (FR-74). Scaffolding (`miniapps/`) now ships in the image.

- 2026-12-22 — Extension/plugin architecture decided (`docs/11-extensions.md`, `D-68`,
  `FR-75`…`FR-78`, `NFR-21`): features ship as admin-toggleable extensions with declared
  dependencies; disabling warns when others depend on it. `AGENTS.md` updated to require it.
- 2026-12-22 — Mini-app framework upgrades for multi-player games (`D-67`, migration 012):
  action log, private state, `maxPayout` with minting, session strip, built-in loader; trial
  games roulette, liar's dice and slots specified (`FR-72`…`FR-74`).

- 2026-12-22 — Mini-app framework fully specified (`docs/09-miniapps.md`, `FR-64`…`FR-71`,
  `D-66`), builder guide `miniapps/README.md` with a starter bundle, `HANDOVER.md`, and
  README/AGENTS/CONTEXT refreshed for the deployed system.

- 2026-12-22 — Governance shipped: polls in groups (yes/no, fixed, member-added; single or
  multiple choice), channel topic and background, pins with the 5-token pin/swap/unpin
  rules, flair with 8-hour suppression and 10-token overwrite, the 50-token UTC-midnight
  allowance, transfers through the profile dialog, and actions proposed as yes/no polls
  (quorum 3, strict majority) applied automatically on pass. Admin console gained
  Governance settings and the Actions catalogue. 274 tests; verified end to end against
  the live host.

- 2026-12-22 — Host auto-deploy verified end to end: the two-minute timer fetched a new
  commit, reset the tracked tree, built and restarted; `deploy/.env` and `data/` untouched.
- 2026-12-22 — Host now deploys `main` itself: `browntown-deploy.timer` checks GitHub every two
  minutes through a read-only deploy key and runs `bin/deploy-from-main.sh` when HEAD moves.

- 2026-12-14 — Deployed to `browntown.timetobrown.men` (proxied DNS, Origin CA certificate,
  Traefik route), voice transcription verified on the host (11 s note in ~4.5 s), nightly
  backup pull and a five-minute health probe on user timers.
- 2026-12-15 — Governance requests captured as `FR-53`…`FR-63` and `NFR-17`/`NFR-18` with
  `D-55`…`D-60`: polls (yes/no, fixed, member-added, single/multi), actions proposed by a
  yes/no vote and applied on pass, per-channel background and topic, pinned messages, name
  flair, and a 50-token daily allowance spent on polls, proposals and agent invocations.
  Design in `docs/06-governance.md`; `O-28`…`O-37` are open.
- 2026-12-15 — All eleven requested features implemented and deployed across five waves:
  profile-first onboarding and handle changes with a 72-hour reservation (FR-42/43), notes
  to self (FR-44), consecutive voice-note autoplay (FR-45), read-aloud TTS with the xAI
  entitlement gate (FR-46/47), typing and recording activity (FR-48), agent identity,
  console and mention-triggered runtime with tools and a daily budget (FR-49/50/51), and
  the admin console with users, invites, audit, export, logs, providers and functions
  (FR-52). 219 tests, deployed as `2867b66`; push.sh is non-destructive by default.
- 2026-12-14 — Clarifications: agent context 20 + 50 page + in-conversation keyword search,
  $5/day spend attributed to the invoking user, per-agent visibility gates, browser-TTS
  first with per-user xAI entitlement, 72-hour handle reservation, and an admin export,
  audit log and console log view.
- 2026-12-14 — Eleven owner feature requests captured as `FR-42`…`FR-52` and `NFR-13`…`NFR-15`
  with `D-36`…`D-45`; the agent/TTS/provider design and its open questions live in
  `docs/04-agents-and-providers.md`.

- 2026-12-14 — Initial specification: requirements (`docs/01-requirements.md`), proposed
  architecture (`docs/02-architecture.md`), host survey (`docs/03-hosting.md`), decision
  log (`docs/00-decisions.md`), vocabulary (`CONTEXT.md`).
- 2026-12-14 — Two grilling rounds closed all 34 product decisions: hostname
  `browntown.timetobrown.men`, Node/Fastify/SQLite/Vue stack, invite-only accounts,
  host-disk media, local faster-whisper behind an adapter, `on-play` transcript default,
  Klipy behind an adapter, membership-only authorization, app-level pull backups, PWA in v1.
  Requirements and architecture updated to match; no open questions remain.
