# 01 — Requirements

Status: draft, 2026-12-14. Requirement IDs are stable and are referenced from commits.
Decisions that gate a requirement are named inline (`O-*` → `docs/00-decisions.md`).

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
| FR-1 | Accounts are created by an admin (invite), never by open self-registration. Creating an account yields a one-time invite link the user redeems to set a password. (`O-4`) |
| FR-2 | Login with handle + password; logout; sessions survive a browser restart for 30 days, sliding. |
| FR-3 | A user can change their own password; an admin can reset anyone's. |
| FR-4 | A user can set a display name (1–32 chars, any script, not unique). Handle is immutable. |
| FR-5 | A user can upload an avatar; the client crops to a square; the server stores a 256 px and 64 px version and refuses files over 5 MB. |
| FR-6 | A user can set a status message (≤140 chars, plain text) or clear it. |
| FR-7 | Any registered user can open another user's profile card: avatar, display name, handle, status message, presence, and actions (message, add to group). |
| FR-8 | Any registered user can search the directory by display name or handle, prefix and substring, debounced, capped at 20 results. The directory contains exactly the registered users — no outside contacts. |
| FR-9 | Presence is one of `online`, `away`, `offline`, shown as a dot on the avatar and in the profile card. Derived from the live connection, never hand-set. |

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
| FR-11 | Any member can create a group: name (1–64 chars), optional avatar, initial members chosen from the directory. The creator is owner. |
| FR-12 | A group owner can add and remove members, promote members to owner, rename the group, and set its avatar. Removed members lose history access immediately. |
| FR-13 | Conversation list shows DMs, groups and channels sorted by last activity, each with unread count, last message preview (text, or “🎤 Voice message”, “📷 Photo”, “GIF”), and presence for DMs. |
| FR-14 | Read cursor per member per conversation drives unread counts and the “new messages” divider. Per-message read receipts are out of scope (`O-8`). |

## 5. Messages

| ID | Requirement |
|----|-------------|
| FR-15 | Send text up to 8,000 characters with emoji, plus an optional attachment. Consecutive messages from one author within 5 minutes group visually. |
| FR-16 | Emoji entry via the OS keyboard and a built-in picker with search and a recently-used row. Rendering uses the platform emoji font — no image sprites. |
| FR-17 | Attach up to 4 images per message (JPEG/PNG/WebP/HEIC, ≤25 MB each); the server strips EXIF, re-encodes to WebP, and generates a thumbnail and a click-to-full-size view. |
| FR-18 | Send a GIF: upload (GIF/WebP, ≤25 MB, animation preserved) or paste a GIF URL the server unfurls into an inline embed. Provider-backed GIF search is out of scope unless `O-7` says otherwise. |
| FR-19 | Record a voice note in the composer (press to start, press to stop and send, explicit cancel discards), up to 10 minutes, with live duration and a level meter. |
| FR-20 | A sent voice note plays inline: play/pause, seek on a waveform, duration, playback speed (1× / 1.5× / 2×), and single-note playback — starting one pauses any other. |
| FR-21 | Every voice note is queued for transcription on upload. Status is visible (`Transcribing…`, transcript, or `Transcription unavailable` + retry). Jobs are retried up to 3 times. (`O-6`) |
| FR-22 | Transcript text is shown per the reader's transcript mode, with a per-message toggle that reveals/hides it immediately: `below` (default: transcript under the bubble), `on-play` (revealed while the note plays, then hidden), `hidden` (only via the toggle). The preference is per user and applies to every voice note (`O-6`). |
| FR-23 | History loads newest-first with cursor pagination; scrolling up fetches older pages; jump-to-unread and jump-to-message by id. |
| FR-24 | A user can edit their own text message (marked “edited”, no edit history) and delete their own message (hard delete of the row, soft delete of attachments after 24 h). Admins can delete any message. |
| FR-25 | Emoji reactions: a small fixed set plus the picker, one row per message, aggregated with counts and the reacting users' avatars on hover. |
| FR-26 | Typing indicator in DMs and groups, throttled to one event per 3 s, expires after 6 s. Not shown in channels. |
| FR-27 | Full-text search across conversations the user is a member of: message text and transcripts, filterable by conversation and author, ≤50 results, snippets highlighted. |

## 6. Channels

| ID | Requirement |
|----|-------------|
| FR-28 | Channels are visible and joinable by every registered user; they cannot be made private. |
| FR-29 | An admin creates, renames and archives a channel; the creator picks whether posting is `everyone` or `admins`. Default: `admins` for announcement-shaped channels (`O-9`). |
| FR-30 | Members of a channel see it in their conversation list; non-joined users see it in a “Channels” directory with a Join button. Joining is one click and marks it read up to now. |
| FR-31 | Archived channels are read-only for everyone except admins, and hidden from the directory unless “show archived” is on. |

## 7. Interface

| ID | Requirement |
|----|-------------|
| FR-32 | Three-pane desktop layout (conversation list, message pane, optional details pane) collapsing to list → conversation → details on narrow screens. |
| FR-33 | Theme = palette × mode. At least four palettes, each defined for light and dark, selectable independently; mode also offers `system`. Choice persists on the account, not just the device. (`O-13` for the palette set) |
| FR-34 | The interface meets WCAG 2.2 AA for contrast in every palette/mode pair, is fully keyboard operable, and announces new messages politely to screen readers. |
| FR-35 | Installable as a PWA on desktop and phone home screens; safe-area aware; offline shows the last cached conversation view with a “reconnecting” banner (`O-12`). |

## 8. Admin surface

| ID | Requirement |
|----|-------------|
| FR-36 | Admin screen: list users (handle, display name, last seen, admin flag), create invite, revoke invite, reset password, promote/demote, deactivate. |
| FR-37 | Admin screen: create channel, change post rights, archive/unarchive, delete a channel (hard delete requires typing its name). |
| FR-38 | Admin screen: STT queue state (pending/running/failed counts, last error) and a per-job retry. |

## 9. Non-functional

| ID | Requirement |
|----|-------------|
| NFR-1 | **Transport security only.** Everything over TLS 1.2+; HSTS; no plaintext fallback. Data at rest is encrypted by the disk, not by the application. |
| NFR-2 | **No end-to-end encryption.** The server can read message text and audio because search and transcription require it. This must be stated in the app's about/help copy, not implied away. |
| NFR-3 | **Authorization on every read.** Message, attachment, transcript, search hit and presence event are all filtered by conversation membership at the source, not in the client. |
| NFR-4 | **Capacity.** ≤10 registered users, ≤20 concurrent sockets, ≤50k messages, ≤20 GB media, ≤5 GB/month new media. Beyond that is a redesign, not a tuning exercise. |
| NFR-5 | **Performance.** First contentful paint < 1.5 s on a home connection; conversation switch < 150 ms server-side; message send round trip < 300 ms within Australia; thumbnail < 200 KB. |
| NFR-6 | **Availability.** Single box; target 99% monthly. A restart must not lose acknowledged messages (WAL + fsync before ack). |
| NFR-7 | **Backups.** Nightly logical backup of the database plus media manifests; ≥14 days retention; restore rehearsed once before v1 (`O-11`). |
| NFR-8 | **Operability.** One `docker compose up -d` deploy; `/healthz`; structured logs with request ids; no external SaaS dependency required to run. |
| NFR-9 | **Upload safety.** Magic-byte validation, per-type size caps, EXIF stripped, SVG refused as an upload, `nosniff` on every media response, per-user rate limits. |
| NFR-10 | **Accessibility & i18n.** English only; all strings centralised for later translation; UI works at 200% zoom. |
| NFR-11 | **Browser support.** Current Chrome, Safari (iOS 16.4+), Firefox; MediaRecorder required for recording, with file-upload fallback. |

## 10. Out of scope for v1

Voice/video calls, screen sharing, message threads, forwarding, disappearing messages,
per-message read receipts, bots/webhooks, federation, multiple workspaces, native apps,
SMS/email notifications, payments, message import from WhatsApp.
