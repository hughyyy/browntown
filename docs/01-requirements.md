# 01 — Requirements

Status: settled 2026-12-14. Requirement IDs are stable and are referenced from commits.
Every requirement traces to a decision in `docs/00-decisions.md` (`D-*`).

## 1. Product

A private, self-hosted chat for one group of at most ten people. It replaces a WhatsApp
group: direct messages, group chats and channels; text with emoji; images, GIFs and voice
notes; voice notes transcribed automatically, with the transcript shown the way each
reader wants it. Secure by default, simple to operate, no cost beyond the existing server.

Explicitly not a WhatsApp clone at scale: no federation, no phone-number identity, no
end-to-end encryption (see `NFR-2`), no native mobile app.

## 2. Roles

| Role | Scope | Gets |
|------|-------|------|
| **Member** | Every registered user | DMs, create groups, join channels, post where allowed, set profile |
| **Admin** | One or more members | Invite/create accounts, reset passwords, create/archive channels, set channel post rights, delete any message |
| **Owner** | The deploy operator (not necessarily an app role) | Shell, database, backups, Traefik route |

Every registered user is a member. Admin is a flag on the user row.

## 3. Accounts and identity

| ID | Requirement |
|----|-------------|
| FR-1 | Accounts are created by an admin (invite), never by open self-registration. Creating an account yields a one-time invite link the user redeems to set a password (`D-22`). |
| FR-2 | Login with handle + password; logout; sessions survive a browser restart for 30 days, sliding. |
| FR-3 | A user can change their own password; an admin can reset anyone's. |
| FR-4 | A user can set a display name (1–32 chars, any script, not unique). Handle is immutable. |
| FR-5 | A user can upload an avatar; the client crops to a square; the server stores a 256 px and 64 px version and refuses files over 5 MB. |
| FR-6 | A user can set a status message (≤140 chars, plain text) or clear it. |
| FR-7 | Any registered user can open another user's profile card: avatar, display name, handle, status message, presence, and actions (message, add to group). |
| FR-8 | Any registered user can search the directory by display name or handle, prefix and substring, debounced, capped at 20 results. The directory contains exactly the registered users — no outside contacts. |
| FR-9 | Presence is one of `online`, `away`, `offline`, shown as a dot on the avatar and in the profile card. Derived from the live connection, never hand-set. |
| FR-41 | QR onboarding: a signed-in device opens Settings → Link a device and shows a 2-minute single-use QR. The new device opens `/pair/<code>`, sees its own name and waits. The signed-in device shows the requesting device (parsed name, masked IP, time) with Approve / Deny; approving issues a normal session for the phone, listed and revocable like any other. The code dies on expiry, deny, or first claim; opening the code twice from different devices is refused (`D-35`). |
| FR-39 | Sessions are multi-device. Settings lists active sessions (device, last used) and revokes any of them; revoking drops that session's sockets immediately. Changing the password revokes every other session (`D-23`). |

### Presence rules

| State | Condition |
|-------|-----------|
| `online` | At least one live WebSocket, page visible, user activity within the last 5 minutes |
| `away` | Live WebSocket but page hidden, or no input for 5 minutes |
| `offline` | No live WebSocket for 60 seconds (grace period to survive reloads/network blips) |

Presence transitions are broadcast to users who share at least one conversation with the
subject, plus everyone for channel participants.

## 4. Conversations

| ID | Requirement |
|----|-------------|
| FR-10 | A DM opens from a profile card or the directory; it is a two-member conversation, one per user pair, created on first message. |
| FR-11 | Any signed-in user can create a group: name (1–64 chars), optional avatar, and any number of initial members **including none** — a group may start with only its creator, who may add people later. The creator is the owner. |
| FR-12 | Group membership: **any member can add** another registered user. **Removal** is allowed for the group owner (its creator) or the person themselves; ordinary members cannot remove others, and site admins have no removal path. The owner can rename the group and set its avatar. There is no promotion — ownership moves only when a site admin transfers it (`FR-52`). A removed member loses history access immediately; when the last member leaves, the group and its messages are deleted. (`D-53`, `D-54`) |
| FR-13 | Conversation list shows DMs, groups and channels sorted by last activity, each with unread count, last message preview (text, or “🎤 Voice message”, “📷 Photo”, “GIF”), and presence for DMs. |
| FR-14 | Read cursor per member per conversation drives unread counts and the “new messages” divider. Per-message read receipts are out of scope (`D-28`). |

## 5. Messages

| ID | Requirement |
|----|-------------|
| FR-15 | Send text up to 8,000 characters with emoji, plus an optional attachment. Consecutive messages from one author within 5 minutes group visually. |
| FR-40 | `@handle` autocompletes from the conversation's members while typing; sent mentions render as profile links and flag the conversation unread for the mentioned user until they read it (`D-11`). |
| FR-16 | Emoji entry via the OS keyboard and a built-in picker with search and a recently-used row. Rendering uses the platform emoji font — no image sprites. |
| FR-17 | Attach up to 4 images per message (JPEG/PNG/WebP, ≤25 MB each); the server strips EXIF, re-encodes to WebP (long side 2048), and serves a 320 px thumbnail via `?size=thumb` plus a click-to-full-size view. HEIC is refused by the sharp build on this host — iOS Safari converts HEIC to JPEG on file-input upload, so iPhone photos still work; revisiting this needs a libheif-enabled sharp. |
| FR-18 | Send a GIF: upload (GIF/WebP, ≤25 MB, animation preserved), paste a direct GIF URL (server downloads one copy, size-capped and validated), or search Klipy from the composer. Klipy search runs in the browser with a public app key from `GET /api/config` (their terms require end-user requests); the provider sits behind a client-side adapter so it can be swapped. |
| FR-19 | Record a voice note in the composer (press to start, press to stop and send, explicit cancel discards), up to 10 minutes, with live duration and a level meter. |
| FR-20 | A sent voice note plays inline: play/pause, seek on a waveform, duration, playback speed (1× / 1.5× / 2×), and single-note playback — starting one pauses any other. |
| FR-21 | Every voice note is queued for transcription on upload. Status is visible (`Transcribing…`, transcript, or `Transcription unavailable` + retry). Jobs are retried up to 3 times. The engine is local faster-whisper behind an adapter, so a hosted engine (e.g. xAI) can be selected later without touching the queue or UI (`D-25`). |
| FR-22 | Transcript text is shown per the reader's transcript mode, with a per-message toggle that reveals/hides it immediately: `on-play` (**default**: revealed while the note plays and for 10 s after it ends or pauses), `below` (always under the bubble), `hidden` (only via the toggle). The preference is per user and applies to every voice note; transcripts are searchable in every mode (`D-26`). |
| FR-23 | History loads newest-first with cursor pagination; scrolling up fetches older pages; jump-to-unread and jump-to-message by id. |
| FR-24 | A user can edit their own text message (“edited” marker, no edit history) and delete their own message. Delete hides it from chat, search, transcripts and media for everyone, while the row, body and media file are retained server-side; no product surface can reveal them (`D-10`, `D-30`). Admins can delete any message. |
| FR-25 | Emoji reactions: a small fixed set plus the picker, one row per message, aggregated with counts and the reacting users' avatars on hover. |
| FR-26 | Typing indicator in DMs and groups, throttled to one event per 3 s, expires after 6 s. Not shown in channels. |
| FR-27 | Full-text search across conversations the user is a member of: message text and transcripts, filterable by conversation and author, ≤50 results, snippets highlighted. |

## 6. Channels

| ID | Requirement |
|----|-------------|
| FR-28 | Channels are readable by every registered user; they cannot be made private and need no invite. |
| FR-29 | Only an admin creates, renames and archives a channel; posting is per channel (`everyone` or `admins`, default `admins`). Membership is implicit: opening a channel creates the membership row and starts unread from that point (`D-29`). |
| FR-30 | Any registered user can open a channel and read its history; opening it creates the membership row so unread starts there. Channels not yet opened are listed in a “Channels” directory. |
| FR-31 | Archived channels are read-only for everyone except admins, and hidden from the directory unless “show archived” is on. |

## 7. Interface

| ID | Requirement |
|----|-------------|
| FR-32 | Three-pane desktop layout (conversation list, message pane, optional details pane) collapsing to list → conversation → details on narrow screens. |
| FR-33 | Theme = palette × mode, from `vuedemonde`'s theme sheet: six light/dark pairs in the switcher, mode also offers `system`. Choice persists on the account, not just the device (`D-31`). |
| FR-34 | The interface meets WCAG 2.2 AA for contrast in every palette/mode pair, is fully keyboard operable, and announces new messages politely to screen readers. |
| FR-35 | Installable as a PWA on desktop and phone home screens; safe-area aware; offline shows the last cached conversation view with a “reconnecting” banner. Web Push notifications are deferred to v2 (`D-32`). |

## 8. Admin surface

| ID | Requirement |
|----|-------------|
| FR-36 | Admin screen: list users (handle, display name, last seen, admin flag), create invite, revoke invite, reset password, promote/demote, deactivate. |
| FR-37 | Admin screen: create channel, change post rights, archive/unarchive, delete a channel (hard delete requires typing its name). |
| FR-38 | Admin screen: STT queue state (pending/running/failed counts, last error) and a per-job retry. |

## 9. Non-functional

| ID | Requirement |
|----|-------------|
| NFR-1 | **Transport security.** Everything over TLS 1.2+ with HSTS and no plaintext fallback. At rest the disk is **not** provider-encrypted: SQLite and media are plaintext on `/opt/browntown/data`, and that is a stated tradeoff (`D-33`). |
| NFR-2 | **No end-to-end encryption.** The server reads message text and audio because search and transcription require it; data at rest is plaintext on the host disk; backups are encrypted before they leave the box. This must be stated in the app's about copy, not implied away (`D-33`). |
| NFR-3 | **Authorization on every read.** Message, attachment, transcript, search hit and presence event are all filtered by conversation membership at the source, not in the client. |
| NFR-4 | **Capacity.** ≤10 registered users, ≤20 concurrent sockets, ≤50k messages, ≤20 GB media, ≤5 GB/month new media. Beyond that is a redesign, not a tuning exercise. |
| NFR-5 | **Performance.** First contentful paint < 1.5 s on a home connection; conversation switch < 150 ms server-side; message send round trip < 300 ms within Australia; thumbnail < 200 KB. |
| NFR-6 | **Availability.** Single box; target 99% monthly. A restart must not lose acknowledged messages (WAL + fsync before ack). |
| NFR-7 | **Backups.** Nightly `sqlite3 .backup` plus media rsync, pulled by the workstation over SSH, age-encrypted, 14 daily + 8 weekly; restore rehearsed before v1 (`D-16`). |
| NFR-8 | **Operability.** `deploy.sh` from a git checkout on the host (`git pull` → build → `up -d`, sha-tagged images, forward-only migrations); `/healthz`; JSON logs to stdout; an external probe alerts after two consecutive failures; no external SaaS needed to run (`D-17`, `D-19`). |
| NFR-9 | **Upload safety.** Magic-byte validation, per-type size caps, EXIF stripped, SVG refused, `nosniff` on every media response, per-user rate limits; only image, GIF and voice types are accepted in v1 (`D-04`). |
| NFR-10 | **Accessibility & i18n.** English only; all strings centralised for later translation; UI works at 200% zoom. |
| NFR-11 | **Browser support.** Current Chrome, Safari (iOS 16.4+), Firefox; MediaRecorder required for recording, with file-upload fallback. |
| NFR-12 | **Bootstrap and recovery.** The first admin is created by a host CLI command that prints a one-time invite; no seeded credentials. The same command recovers a locked-out install (`D-18`). |

## 10. Requests added 2026-12-14

Owner-stated feature requests after the v1 build. Requirement IDs continue the sequence;
each names the decision it rests on and the open question it still carries.

### 10.1 Accounts

| ID | Requirement |
|----|-------------|
| FR-42 | A person who has just redeemed an invite lands on the profile configuration page (display name, avatar, status, theme, transcript mode) instead of the chat list, with a working “Skip for now”. The redirect happens once per account, not on every sign-in. (`D-37`) |
| FR-43 | A user can change their own handle when the target is free. A successful change starts a 48-hour cooldown before the next, and the previous handle stays reserved for 72 hours; admins are exempt from both. Mentions render the account's **current** handle — the message stores a user reference and the display text is resolved at render time — so old messages show the new name. (`D-38`, `O-27`) |

### 10.2 Conversations and voice

| ID | Requirement |
|----|-------------|
| FR-44 | “Notes to self”: every user has a private conversation with themselves, pinned at the top of the conversation list, usable for text, images, GIFs and voice notes, visible and in sync on every signed-in device, and searchable like any other conversation. No presence or typing indicator is shown in it. (`D-36`) |
| FR-45 | While a voice note plays, when it ends naturally the next consecutive voice note in the same conversation plays automatically — continuing across a run of voice notes until a non-voice message, a gap of more than 5 minutes, the end of the thread, or any pause, stop or seek by the reader. The player carries an “Autoplay” toggle, **on by default**, stored on the account. (`D-39`) |
| FR-46 | Any text message has a “Read aloud” action; playback is spoken through the TTS adapter with play/pause/stop, one utterance at a time, and never plays attachments. Failure shows an inline error instead of silence. (`D-40`) |
| FR-47 | Profile settings expose the voice: engine choice (browser, server, xAI) and, for xAI, the voice personality, with a preview. xAI voice is admin-gated per user: it ships off, is enabled first for the owner, then by user, and the personality selector appears only once that user's gate is open (day-3 decision pending). The choice is stored on the account. (`D-40`) |
| FR-48 | The bottom of a thread shows live activity in **DMs and groups** (channels keep the no-typing rule of `FR-26`): for every member typing or recording, their avatar at the strip's left; the classic three bouncing dots for typing, a microphone badge for recording, up to three avatars with "+N" beyond that, and a text form ("carol is recording", "carol and bob are typing"). Nothing appears for the reader's own activity. (`D-45`) |

### 10.3 Agents

| ID | Requirement |
|----|-------------|
| FR-49 | An admin can create an agent — handle, display name, avatar, description — that appears in the directory and sidebar exactly like a person and can be messaged directly. Agents have no password, no sessions and no presence; they answer a DM with one response per user message. (`D-41`) |
| FR-50 | An admin adds an agent to a group or channel (initially admins only; members can later leave with it). In a conversation it speaks only when `@handle`-mentioned, exactly once per mention, and never spontaneously. Anyone in a conversation containing the agent can interact with it regardless of the agent's directory visibility. (`D-42`, `D-48`) |
| FR-51 | Each agent carries configurable rules: provider and model, personality and system prompt, a default context of the last 20 messages including transcripts, paging back up to 50 more per request with no depth limit, keyword search over multiple terms **limited to the invoking conversation**, web search through an adapter, per-tool toggles and caps, a timeout and an output limit. One final response per invocation; cross-conversation context is forbidden. (`D-43`, `D-46`) |
| FR-52 | An admin console manages: registered users (search, promote/demote, deactivate, issue a password-reset link), invite links (create, list, revoke, see who used them), agents and their rules, providers — tokens for Klipy, xAI, OpenRouter, Hugging Face and Scrappey, never echoed back after saving — the function→provider/model/voice map, agent spend tracked per user and per agent against one **aggregate** daily cap ($5 default; attribution is informational, nothing is charged per user), conversation metadata for every group and channel (name, owner, member list, creation date, message count) with ownership transfer, a data export, an admin-action audit log and a read-only system console log view. No message bodies are readable from it. (`D-44`, `D-47`, `D-49`, `D-54`) |

### 10.4 Non-functional additions

| ID | Requirement |
|----|-------------|
| NFR-13 | Agent invocations run server-side with a per-conversation rate limit, a hard timeout and a tool-call cap; a failure posts nothing or a clearly marked error, never a half answer, and never blocks chat delivery. |
| NFR-14 | Provider tokens live server-side only, are masked in the console after saving, are never sent to a client, and changes take effect without a redeploy. |
| NFR-16 | **Spend and audit.** Every agent invocation records provider, model, tokens and cost, attributed to the invoking user; the console shows per-user and per-agent totals and enforces one aggregate daily cap. Admin actions append to an audit log the application never edits. |
| NFR-15 | TTS, agent and search failures degrade gracefully: the feature that failed says so in place, and the rest of the conversation keeps working. |

## 11. Governance: polls, actions, tokens (added 2026-12-15)

Owner-stated feature set. Decisions `D-55`…`D-60`; open questions `O-28`…`O-37` in
`docs/00-decisions.md`; the model and flows are in `docs/06-governance.md`.

### 11.1 Polls

| ID | Requirement |
|----|-------------|
| FR-53 | Any member with enough tokens can create a poll in a **group** (channels and DMs have none): a question (≤200 chars), a kind — `yes_no`, fixed `options`, or `open` answers — and `single` or `multiple` choice. Fixed polls carry 2–10 options; a poll may carry a duration (default 24 h) and closes early on the creator’s or an owner/admin’s request. Results update live, show counts and voters on hover, and a closed poll shows the final tally. (`D-57`) |
| FR-54 | In an `open` poll any member may add an option (≤80 chars) until the poll closes; duplicates are refused case-insensitively and each added option shows who added it. One vote per member (per option for `multiple`); a vote may be changed until close. |

### 11.2 Channel surfaces

| ID | Requirement |
|----|-------------|
| FR-55 | A channel carries a **background image**, shown behind the message pane with a contrast-safe overlay, legible in every theme. Uploaded through the media path, served only to members, replaced or cleared by an owner/admin or by a passed action. |
| FR-56 | A channel carries a short **topic** (≤140 chars) shown in its header, editable by an owner/admin. |
| FR-57 | Any member can **pin** a message for **5 tokens**; unpinning costs 5, and replacing one pinned message with another costs 5 total (the unpin and the pin are one charge). Up to 5 pins per conversation, listed in a panel from the header with the pinning user and time. Pins survive edits and disappear with a deleted message. (`D-61`) |
| FR-58 | A user may set a **flair** — a label of up to **16 characters** (letters, numbers, emoji) shown next to their display name everywhere. It can be **suppressed** for 8 hours by a passed action, after which it returns automatically, or **overwritten** by another flair for 8 hours (`FR-59`). (`D-59`, `D-62`) |

### 11.3 Actions and proposals

| ID | Requirement |
|----|-------------|
| FR-59 | An **action** is a named, parameterised change the server can apply. The initial catalogue: `set_channel_background`, `set_channel_topic`, `set_member_flair`, `suppress_member_flair` (8 h, then the flair returns), `overwrite_member_flair` (10 tokens, 8 h), `set_member_voice` (TTS voice/model). Proposing an action opens a **yes/no poll** attached to it; the proposer is recorded with the parameters, and when the poll passes the server applies the change and records the result. A failed application notifies the proposer and is logged, never rolled back silently. (`D-58`) |
| FR-60 | The catalogue and the token price of each action are data, editable in the admin console; a new or edited action is itself an object that can be proposed and voted on (for example “remove X’s flair for 7 days”), so governance can change governance. (`D-58`) |

### 11.4 Tokens

| ID | Requirement |
|----|-------------|
| FR-61 | Every account holds a **token balance**. At UTC midnight the balance is reset to **50** (unspent tokens do not accrue); the balance is public on the profile card and in the member list. (`D-55`) |
| FR-62 | Starting a poll, proposing an action, invoking an agent, pinning, unpinning and replacing a pin each cost **5 tokens** by default; overwriting another user’s flair costs **10**. Prices are per action in the catalogue (the price is per action in the catalogue), deducted from the invoking user at the moment of the attempt; an insufficient balance blocks the action with a clear message and spends nothing. (`D-56`) |
| FR-63 | A token **ledger** records every grant and spend, and every **transfer** between users, with reason, reference and timestamp; the balance is always derivable from it. A user’s profile card carries a **Send tokens** button that opens a small dialog for amount and confirmation; the debit and credit commit in one transaction and neither balance may go negative. The ledger is visible to the user and to admins. (`D-63`) |

### 11.5 Non-functional additions

| ID | Requirement |
|----|-------------|
| NFR-17 | **Ledger integrity.** A spend and the action it pays for commit in one transaction; a retried request never double-charges; balances never go negative. |
| NFR-18 | **Governance observability.** Every poll, vote, proposal, execution and token spend emits an operator event (`FR-52` console), with identifiers but no message bodies. |

## 12. Mini-app framework and fun batch (added 2026-12-22)

Planned; full specification in `docs/09-miniapps.md`, builder guide in `miniapps/README.md`.
Decided shape `D-66`; open `O-39` (first fun batch) and `O-42` (stake caps).

| ID | Requirement |
|----|-------------|
| FR-64 | A mini-app is a directory holding a schema-validated `manifest.json` and static assets (html/js/css/images), installed under `/miniapps/<id>/` and described by id, name, version, entry, player bounds, permissions (`members`, `stake`, `settle`, `storage`, `state`) and `maxStake`. |
| FR-65 | An admin installs apps by zip upload (≤2 MB, ≤50 files, type allowlist, no symlinks/traversal), enables or disables them, and restricts them to selected channels; built-in apps live under `miniapps/` in the repo. |
| FR-66 | A member launches an enabled app in a conversation; the server opens a session, posts a session card (Join/Open, players, pot) and broadcasts state changes; players join while the session is open. |
| FR-67 | The host bridge (postMessage v1) exposes ctx, members, balance, session, stake, state, state.private, action, settle, storage.get/set and close, plus host events; the app runs in a sandboxed iframe without same-origin, with CSP blocking all network access; it never receives cookies, tokens or message bodies. |
| FR-68 | Stakes move balance → escrow via the ledger (`game_stake`, per-player session total ≤ maxStake, daily cap 50); settlement (owner only, one shot) validates integer payouts ≤ maxPayout (≤ pot when unset) with payees in the session, credits `game_payout` and records any excess over the pot as minted; cancel/abandon refunds (`game_refund`); every stake, action, state version and payout is logged and publicly visible in the session. |
| FR-69 | A developer kit ships: `miniapps/_template/` (manifest, html, app.js, reference `bridge.js`), a local harness with a fake host, and the guide `miniapps/README.md` covering build, test and submission. |
| FR-70 | The admin console gains a Mini-apps section: install, enable/disable, per-channel allow-list, recent sessions with payouts, cancel-with-refund and delete; all admin actions audited. |
| FR-72 | Roulette built-in app: live multi-player single-spin session with a 30 s betting countdown, red/black at 2× and a single number at 10×, bets recorded in the ordered action log, owner-driven spin shown to all, settled once. |
| FR-73 | Liar's Dice built-in app: 2–6 players, 1-token buy-in, private dice, turn-based bids and challenges in the action log, loser of each challenge drops a die, last player takes the pot. |
| FR-74 | Slot machine built-in app: single-player session with 1–5 token spins and a 10×/5×/3×/2×/1× pay table, watchable read-only by other channel members, minted winnings when above the pot. |
| FR-71 | Built-in fun batch (no framework needed): coin flip/dice with a stake, token drop claimed by the first taker, prediction bets on yes/no polls paying pro-rata, emoji rain on a message (2 tokens), and a temporary display-name override action (8 h, 5 tokens). |
| NFR-19 | Sandbox and bundle isolation: iframes are served without `allow-same-origin`, bundles pass strict validation, and nothing an app sends is trusted until re-validated by the server. |
| NFR-20 | Wager integrity: stakes, actions and payouts commit atomically, balances never go negative, a settlement never pays more than `maxPayout` or runs twice, minting above the pot is recorded and logged, and an admin ledger adjustment with audit is the only correction path. |

## 13. Extensions and plugins (added 2026-12-22)

Decided architecture `D-68`; specification `docs/11-extensions.md`; authoring rules in
`AGENTS.md`. Implementation is scheduled (loader + registry first, then the existing
optional features are declared as extensions).

| ID | Requirement |
|----|-------------|
| FR-75 | Every new feature is an extension: a folder with a descriptor (`id`, `name`, `description`, `version`, `dependsOn`, `plugin`, optional `onEnabledChange`, `surfaces`) listed in the extension registry; it owns its server plugin, client folder and migrations and does not edit core modules. |
| FR-76 | The admin console has an Extensions page: each extension shows enabled state, dependencies and dependents; enabling requires every dependency enabled (409 `missing_dependency` with the list); disabling something enabled extensions depend on is refused with 409 `has_dependents` and the list, unless confirmed with `force`, which disables the dependents too in one transaction. Every toggle writes an audit row and an event. |
| FR-77 | A disabled extension is inert and invisible without a restart: its routes answer 404 `extension_disabled`, its background loops stop, its client surfaces are hidden via `GET /api/extensions`, and re-enabling restores everything. |
| FR-79 | The composer's image draft offers Send (unchanged) and **Deep fry**; Deep fry launches the built-in `deepfry` mini-app with the draft image as launch input. |
| FR-80 | The fryer shows the five core sliders with the reference ranges and defaults (brightness −10–30/15, contrast 0–300/155, sharpen 0–800/83, saturation 0–300/0, noise 0–100/18), applied in that order. |
| FR-81 | JPEG controls: before/after/both (after on by default), repetitions 1–200 (28), quality 0–0.5 step 0.025 (0.175); each pass draws the 2-px edge tear, encodes at `quality + rand(0…0.025)` and decodes (reference pipeline). |
| FR-82 | Bulge tool enabled by default: click the canvas to add a draggable nub, left-click a nub removes it; global strength (−1…1, 0.7) and radius (0…1, 0.2), radius scaled by (w+h)/2; bulge runs before the filters. |
| FR-83 | Right-clicking a nub opens an override popup with a checkbox that reveals per-node strength and radius sliders; while dragging those sliders the popup and controls fade to 30–50 % opacity; overrides are per node, survive global changes, and are cleared by unticking. |
| FR-84 | Send to chat returns the rendered JPEG to the composer as a draft attachment replacing the source draft, ready to send with a caption; closing or cancelling leaves the original draft untouched. |
| FR-85 | Framework support: session launch input (`input` ≤1 KB, delivered as `ctx.launch`), `attach` bridge method and permission (image blob ≤8 MB returned to the host, uploaded as a photo draft), and `GET /api/uploads/:id/preview` for the uploader's own unclaimed draft. |
| NFR-22 | The fryer runs entirely in the sandboxed iframe (no network, no cookies); rendering is debounced while dragging and long JPEG loops report progress; vendored libraries are pinned MIT copies or equivalent local code. |
| FR-78 | Existing optional features (polls, governance surfaces, actions, providers, agents, TTS, mini-apps, built-in games, fun batch) are declared as extensions with their dependency graph (`docs/11-extensions.md` §5); `miniapps` is an extension that games depend on. |
| NFR-22 | **Deep-fry pipeline fidelity.** Slider ranges, defaults, filter order, JPEG edge-tear/jitter and bulge scaling match the captured reference behaviour (`docs/12-deepfry.md` §2), with per-node overrides layered on top. |
| NFR-21 | Extension isolation: no cross-extension imports of private internals (only documented contracts or `src/shared`), dependency cycles refused at startup, and a broken or disabled extension must never prevent the core from booting. |

## 14. Out of scope for v1

Voice/video calls, screen sharing, message threads, forwarding, pinning, disappearing
messages, per-message read receipts, generic file attachments, Web Push notifications (v2),
admin moderation read access, revealing deleted messages, agent-initiated messages without
a mention, agent tool use beyond conversation context and web search, token transfers between
free-form user-defined action types, token purchases or any real-money exchange, server-run
game engines for provably fair play, private per-player app state, app access to message
bodies or other channels, federation, multiple workspaces, native apps, SMS/email
notifications, payments, message import from WhatsApp.
