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
| D-20 | Repo lives at `04-web-ui/browntown`; lowercase kebab-case per `CONVENTIONS.md`. Private remote `github.com/hughyyy/browntown` (created 2026-12-22). | env |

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
| D-34 | Removal from a group takes effect immediately (sockets dropped, history gone); the person's messages stay attributed. Leaving is always allowed, and when the last member leaves the group and its messages are deleted with it. Rejoining needs a member or admin to add you again. | user |

## Added 2026-12-14 (feature requests)

| ID | Decision | Source |
|----|----------|--------|
| D-36 | Every user has a private self-conversation ("notes to self"), pinned first in the list, carrying any message type, synced across devices and searchable, with no presence or typing indicator. | user |
| D-37 | After redeeming an invite the person lands on profile configuration once (display name, avatar, status, theme, transcript mode) with a skip. | user |
| D-38 | A user may change their own handle when it is free; a 48-hour cooldown applies between changes and the previous handle stays reserved for 72 hours. Admins are exempt. Mentions render the account's **current** handle: the mention stores a user id and the display text is resolved at render time, so old messages show the new handle. | user |
| D-39 | Voice notes auto-play consecutively inside a conversation with an in-player toggle, on by default and stored on the account; the run stops at a non-voice message, a >5-minute gap, the end of the thread, or any reader action. | user |
| D-40 | Read aloud uses a TTS adapter: browser engine on day 1, server and xAI implementations later. Rollout is admin-gated per user — xAI voice ships off for everyone, enabled first for the owner, then by user. Voice personality is chosen on the profile only once that gate is open (day 3, undecided). | user |
| D-41 | Agents are admin-created contactable targets with handle, display name, avatar and description; no password, no sessions, no presence; reachable by DM like a person. | user |
| D-42 | An agent enters a group only when explicitly added, and speaks only when mentioned, once per mention, never spontaneously. | user |
| D-43 | Agent rules per agent: provider/model, personality and system prompt, context allowance, per-tool toggles (read context, keyword search, web search) with caps, timeout and output limit; exactly one final response per invocation. | user |
| D-44 | The admin console owns users, invites, reset links, agents, providers (Klipy, xAI, OpenRouter, Hugging Face, Scrappey), the function→provider/model/voice map, per-user usage and agent spend, conversation metadata for every group and channel with ownership transfer, data export, an admin-action audit log and a read-only system console log view. Tokens are masked after saving. No message bodies (`D-54`). | user |
| D-45 | The activity strip shows typing (stacked avatars + bouncing dots) and recording (microphone badge) in **DMs and groups**, up to three plus "+N", and never the reader's own activity. Channels keep the existing no-typing rule (`FR-26`). | user |
| D-46 | Agent context: the last 20 messages including transcripts by default; the agent may page back up to 50 messages per request with no depth limit, and may keyword-search (multiple terms) **only inside the conversation that invoked it**. Cross-conversation context is forbidden. | user |
| D-47 | Agent spend is **tracked, not charged per user**: one aggregate daily cap (admin-configurable, **$5 default**) applies to total agent spend, and every run is attributed to the user who invoked or messaged the agent so the console can show per-user and per-agent breakdowns for information. No individual user budget exists. | user |
| D-48 | Agent provisioning: multiple agents, each with personality, system prompt and per-tool limits. Only admins add agents to groups/channels. Each agent carries a visibility flag — visible to all users for DMs, or hidden from the sidebar and enabled per user; anyone in a conversation containing the agent can always interact with it. | user |
| D-49 | The admin console gains a data export, an admin-action audit log, and a read-only system console log view (`FR-52`, `NFR-16`). | user |
| D-50 | Provider tokens are stored in the database encrypted with AES-256-GCM under a key in `deploy/.env` (`TOKEN_ENC_KEY`, with a key id for rotation). The console is write-only: it returns `{configured, updatedAt, last4}`, never the value; decryption happens only at call time and never reaches a log; a small CLI re-encrypts on key rotation; the audit log records changes without values. This protects DB dumps and backups, not a compromised root. | user |
| D-51 | The $5 daily cap is an aggregate stop: when total agent spend for the day reaches it, new runs are refused and the console shows the halt with the runs behind it. Attribution per user is recorded for visibility only. Reset at UTC midnight. | user |
| D-52 | Mentions are stored as spans (offset, length, user id) beside `message_mentions`; the display text is resolved from the account's current handle at render time, and an edit recomputes spans. A handle change rewrites nothing. | user |
| D-53 | Group rights: creation needs only the creator, who is the **group owner**; any member may add; removal is the owner or the member themselves; no promotion; an emptied group is deleted. | user |
| D-54 | Site-admin inspection is metadata-only: every group and channel's name, owner, member list, creation date and message count, with the power to transfer ownership. No message bodies and no removal rights, so `D-30` stands. The role is `owner` in the model, labelled "Group owner" in groups. | user |
| D-55 | Tokens: every account holds 50 at each UTC midnight, reset rather than accrued; the balance is public on the profile card and member list. | user |
| D-56 | Prices are data: 5 tokens by default for starting a poll, proposing an action, invoking an agent, pinning, unpinning or replacing a pin; overwriting another user's flair costs 10. | user |
| D-57 | Polls support yes/no, fixed custom options and member-added answers, with single or multiple choice. | user |
| D-58 | Actions are first-class, parameterised changes; a proposal is a yes/no poll and a pass applies the change. Creating, editing or removing an action is itself an action, so governance changes by the same mechanism. | user |
| D-59 | Channels carry a background and a topic; messages can be pinned; users can set a flair. A flair is **suppressed** or **overwritten** for 8 hours rather than deleted, and returns by itself. | user |
| D-60 | The action catalogue and every price are data editable from the admin console. | user |
| D-61 | Pinning costs 5 tokens, unpinning 5, and swapping one pinned message for another is a single 5-token charge covering both. | user |
| D-62 | Flair is ≤16 characters. A passed action suppresses a flair for 8 hours (it returns automatically) or overwrites it with another for 8 hours at 10 tokens; durations are configurable later. | user |
| D-63 | Token transfers between users are in scope: a profile card carries a Send tokens button with an amount-and-confirmation dialog; debit and credit commit together. | user |
| D-64 | A failed action execution notifies the proposer and logs; nothing is undone automatically and a later action can revert it. | user |
| D-65 | Token transfers move any whole amount up to the sender's balance, with no fee, daily cap or minimum; only person accounts can send or receive (an agent cannot spend, so tokens sent to one would be lost). | user |
| D-66 | Mini-app framework shape accepted: static bundle + validated manifest, sandboxed iframe (no same-origin, no network), versioned postMessage bridge (ctx, members, balance, session, stake, state, settle, storage), server-held escrow with owner-declared settlement, public audit and admin correction, apps see the member list only (never message bodies), installed by admin zip upload or built-in under `miniapps/`. Full spec in `docs/09-miniapps.md`. | user |
| D-67 | Mini-app framework upgrades for live multi-player games: ordered action log (`action`), per-player private state (`state.private`), manifest `maxPayout` with minting above the pot (safe under the daily reset), "Live now" session strip instead of a session message, repeated `stake` up to the per-session maxStake, spectators read-only, built-in loader, ledger reasons `game_stake`/`game_payout`/`game_refund`. | user |
| D-68 | Extension architecture: every new feature is an admin-toggleable extension with a descriptor (`id`, `dependsOn`, plugin, optional surfaces, loops) registered in a registry; core modules are closed and extended only through documented extension points; enabling needs enabled dependencies; disabling warns with the dependent list and requires `force` (which cascades); a disabled extension's routes 404 `extension_disabled`, loops stop and UI hides without a restart. Spec in `docs/11-extensions.md`. | user |
| D-69 | Built-in mini-app `deepfry` (single editor, read-only spectators): reproduces deepfriedmemes.com defaults and pipeline (5 sliders, JPEG before/after/both with repetitions & jittered quality, edge tear, bulge before filters) with the bulge tool on by default; adds per-node strength/radius overrides via right-click popup whose controls fade to 35% while adjusting; launched from the composer draft's Deep fry action and returns the image to the composer draft. | user |
| D-70 | Framework upgrade for the fryer: session `input` (≤1 KB, `ctx.launch`), `attach` permission and bridge method returning an image blob ≤8 MB to the host (uploaded as a photo draft, ends the session), host-materialised `ctx.launch.imageDataUrl`, and `GET /api/uploads/:id/preview` for the uploader's own unclaimed draft. | user |

## Open

| ID | Question | Round |
|----|----------|-------|
| O-39 | Which fun quick wins go in the first batch? Recommendation: coin flip/dice, token drop, prediction bets on polls, emoji rain, temporary display name. | next |
| O-44 | Deep-fry output destination: composer draft (caption + Send) or straight into the chat? Recommendation: composer draft. | next |
| O-45 | Fried output through the normal upload pipeline (re-encoded to WebP) or stored as JPEG to preserve artefacts? Recommendation: normal pipeline. | next |
| O-46 | Deep-fry sessions: single editor with read-only spectators, or collaborative editing? Recommendation: single editor. | next |
| O-47 | Fryer `maxWidth` 800 like the reference or higher? Recommendation: 800. | next |
| O-48 | Vendor CamanJS/glfx.js (MIT) in the bundle or reimplement locally? Recommendation: vendor pinned copies if licences check out. | next |
| O-42 | Default caps for mini-app stakes: `maxStake` 20 per app and a 50-token daily game-stake cap per user (one day's allowance). Confirm or adjust. | next |

`O-40`, `O-41` and `O-43` closed by `D-66` (owner-declared settlement with admin correction;
admin zip plus built-in repo folder; member list only).

## Implementation choices (no product consequence)

These are settled during the build, not asked: the alert webhook vendor, which six
palette pairs are in the switcher, PWA icon/branding, invite link copy, Klipy
attribution wording, avatar placeholder style, and the exact log field set.
