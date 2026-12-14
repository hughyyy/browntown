# 00 — Decisions

Every product decision, settled 2026-12-14 in two grilling rounds. Source: **user**
(answered explicitly) or **env** (fact of the host/workspace, confirmed). An
implementation choice with no product consequence is recorded at the bottom.

Nothing here is pending. Changes go through this table first, with the affected doc
updated in the same commit.

## Product and scope

| ID | Decision | Source |
|----|----------|--------|
| D-01 | Private, self-hosted chat replacing one WhatsApp group; no federation, no phone-number identity. | user |
| D-02 | Scale ceiling ≤10 registered users; optimise for correctness and security, not concurrency. | user |
| D-03 | Conversation kinds: DM, group, channel. Channels are readable by every registered user. | user |
| D-04 | Message payloads: text + emoji, images, GIFs, voice notes. No generic file attachments in v1. | user |
| D-05 | Voice notes are transcribed automatically by the server. | user |
| D-06 | Transcript display is a per-user preference with three modes (`below`, `on-play`, `hidden`) plus a per-message toggle. | user |
| D-07 | Profile: avatar, editable display name, immutable handle, status message, presence (`online`/`away`/`offline`). | user |
| D-08 | Any registered user can search the directory and add people to groups. | user |
| D-09 | UI offers several colour palettes, each in light and dark, plus `system`. | user |
| D-10 | History is kept indefinitely. Deletion hides a message from every product surface but retains the row, body and media. | user |
| D-11 | @mentions ship in v1: autocomplete, profile link, unread flag on the conversation. | user |
| D-12 | Out of scope v1: threads, forwarding, pinning, per-message read receipts, voice/video calls, bots, E2E. | user |

## Hosting and operations

| ID | Decision | Source |
|----|----------|--------|
| D-13 | Host: Linode `108781199` (`g6-dedicated-4`, ap-southeast, Ubuntu 24.04). | user + env |
| D-14 | Deploy as one compose project at `/opt/browntown`, no published host ports, joined to the existing `suite-edge` Traefik network; routing via a file-provider route in `/etc/traefik/dynamic/`. | env |
| D-15 | Public hostname `browntown.timetobrown.men`, Cloudflare-proxied, Cloudflare Origin Certificate, router `tls: {}` (the `ttb.yml` pattern). DNS record and Origin cert are created in the Cloudflare dashboard — the edge's token is scoped to `sichbilden.dev` only. | user |
| D-16 | Backups: nightly `sqlite3 .backup` + media rsync **pulled** from the workstation over SSH, age-encrypted, 14 daily + 8 weekly, restore rehearsed before v1. Linode Backups stays a host-policy question for the other projects, not this repo. | user |
| D-17 | Deploy path: `/opt/browntown` is a git clone; `deploy.sh` runs `git pull`, `docker compose build`, `up -d`, tags images with the git sha, refuses a dirty tree. Migrations are forward-only and run on container start. | user |
| D-18 | First admin via CLI on the host (`npm run admin:create`), which prints a one-time invite; every other account comes from an in-app invite. No seeded passwords. | user |
| D-19 | Logs: structured JSON to stdout with rotation; `/healthz` wired to the compose healthcheck; a workstation cron probes the URL and alerts after two consecutive failures via a webhook. Existing syslog-ng→Datadog path left alone. | user |
| D-20 | Repo lives at `04-web-ui/browntown`; lowercase kebab-case per `CONVENTIONS.md`. No remote yet. | env |

## Application

| ID | Decision | Source |
|----|----------|--------|
| D-21 | Stack: Node 24 LTS (the workstation runs v24.21.0; both dev and the image use it) + Fastify + `@fastify/websocket` + `better-sqlite3` (WAL) + Vue 3/Vite SPA; `sharp` and `ffmpeg` in the app image; a separate Python/faster-whisper worker image. | user |
| D-22 | Accounts are admin-created with a single-use, 7-day invite link; the person sets handle and password (≥12 chars, argon2id); 30-day sliding session cookie; no email anywhere. | user |
| D-23 | Sessions are multi-device with a visible list (device, last used) and per-session revoke; a password change revokes every other session. | user |
| D-24 | Media lives on the host disk at `/opt/browntown/data/media`, served through an authorised `/media/:id` route (membership checked per request, `Range` supported). Images re-encoded to WebP; only normalised Opus is kept for voice. | user |
| D-25 | Transcription: local `faster-whisper` `small` int8 in a worker container, one job at a time, behind an engine adapter so a hosted model (e.g. xAI) can be added later without touching the queue or UI. | user |
| D-26 | Default transcript mode is `on-play`: shown while a note plays and for 10 s after it ends or pauses; `below` and `hidden` are one setting away; the per-message toggle always works; transcripts are searchable in every mode. | user |
| D-27 | GIFs: upload, paste-a-URL mirroring (server downloads one copy, size-capped, magic-byte checked), and Klipy search **made from the browser** with a public app key served by `GET /api/config` — Klipy's integration terms require end-user-client requests. The key is public by design; the provider stays behind a client-side adapter. CSP allows `api.klipy.com` and the `static*.klipy.com` image hosts. | user |
| D-28 | v1 chat surface: typing indicators, reactions, edit with an "edited" marker, delete, and full-text search over message text and transcripts. No per-message receipts, threads, forwarding or pinning. | user |
| D-29 | Channels: readable by every registered user immediately; the membership row is created on first open so unread counts start there; posting is per channel (`everyone` or `admins`, default `admins`); only admins create channels; archived channels are read-only. | user |
| D-30 | Authorization is membership-only for everyone, admins included. There is no product path to a conversation you are not in; shell/DB/backup access is documented break-glass, not a feature. | user |
| D-31 | Themes come from `vuedemonde`'s `theme.css` (24 themes, 12 light/dark pairs); the switcher exposes six pairs plus the light/dark/system mode. | user |
| D-32 | Client: installable PWA (manifest, icons, app-shell cache, safe-area, reconnecting banner) in v1; Web Push deferred to v2 behind a flag. | user |
| D-33 | Security posture: TLS in transit, plaintext SQLite and media at rest, backups encrypted before leaving the box, and an explicit "not end-to-end encrypted" statement in the app's about copy. | user |
| D-35 | Device onboarding by QR: a signed-in device mints a 2-minute single-use code; the new device opens `/pair/<code>` and waits; the signed-in device lists the requester (parsed device name, masked IP, time) and approves or denies; approval issues a normal revocable session. Any signed-in user can pair their own devices. | user |
| D-34 | Removal from a group takes effect immediately (sockets dropped, history gone); the person's messages stay attributed; the last owner cannot leave or be removed; rejoining needs a new invite. | user |

## Implementation choices (no product consequence)

These are settled during the build, not asked: the alert webhook vendor, which six
palette pairs are in the switcher, PWA icon/branding, invite link copy, Klipy
attribution wording, avatar placeholder style, and the exact log field set.
