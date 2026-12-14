# W2-G — CHAT-UI

## Landed
- `src/client/pages/ChatPage.vue` — body replaced by a one-line `<ChatRoot />` mount.
- `chat/ChatRoot.vue` — shell panes, `/` + `/c/<id>` (captured before the router rewrites it, normalised to `/?c=`), overlays, realtime mount, account-scoped reset.
- `chat/ConversationList|ConversationHeader|ConversationDetails.vue` — activity order, unread/@ badges, DM presence, channel policy/archived badges, members pane.
- `chat/MessageList.vue`, `MessageItem.vue`, `PendingMessage.vue`, `MessageBody.vue`, `MessageActions.vue`, `ReactionChip.vue` — day separators in local time, 5-min grouping, unread divider + jump, `before` paging with anchor held, search focus flash, spinner/retry bubbles, mention profile buttons, hover/focus menu, aggregated chips with reacting-user avatars.
- `chat/Composer.vue`, `EmojiPicker.vue`, `GifPanel.vue` — autosize, Enter/Shift-Enter, `@` listbox with arrow/Enter, 7,500 counter, drag/drop + paste, upload progress, emoji search/recents, Klipy + URL mirror, named blocked state.
- `chat/VoiceRecorder.vue`, `VoicePlayer.vue`, `TranscriptView.vue` — MediaRecorder + WebAudio level + 10-min cap + audio-file fallback; waveform seek, 1×/1.5×/2×, single-note playback, IndexedDB peaks; three transcript modes, per-message override, shimmer, retry.
- `chat/SearchOverlay.vue`, `ImageViewer.vue`, `NewGroupDialog.vue`, `DialogShell.vue`, `TypingIndicator.vue`, `GifTile.vue`, `ShellBridge.vue`, `Icon.vue`.
- Modules: `store.ts` (model, optimistic sends, unread/presence/typing, transcript cache), `realtime.ts`, `media.ts`, `webm-duration.ts`, `idb.ts`, `clock.ts`, `emoji.ts`, `present.ts`, `transcript-mode.ts`, `playback-registry.ts`, `url.ts`, `types.ts`.

## WS lifecycle
- One socket while the chat is mounted; an unmount/remount (settings → chat) counts as a reconnect. Backoff 1 s → 30 s + jitter; `online` and visibility changes resend presence.
- Frames validated by `serverFrameSchema`: `message.new` (dedupe, claim optimistic bubble, unread/mention count), `message.updated`, `message.deleted` (tombstone), `transcription.updated` (+IndexedDB), `presence.changed`, `typing`, `read.updated`, `session.revoked`, `hello`.
- Resume: refresh summaries + channels, mark other loaded windows stale, fetch `after=<last id>` (≤4 pages), mark read when pinned.
- `session.revoked` → reset store, route `/login?reason=session_revoked`, polite announcement. Close 4001 without that frame = removal (`D-34`): refresh lists, drop a vanished conversation, reconnect.
- Read cursors queue until the socket opens; typing is throttled client-side to one frame per 3 s.

## Transcript state
| State | Visibility by mode (`D-26`) | Render |
|---|---|---|
| `pending` / `running` | on-play: while playing + 10 s; below: always; hidden: toggle only | shimmer + “Transcribing…” |
| `done`, text | same | selectable plain text |
| `done`, empty | same | “No speech detected.” |
| `failed` | same | “Transcription unavailable.” + Retry (`POST …/transcription/retry`) |

`on-play` reveals on play and for 10 s after pause/end; `below` always; `hidden` only via the toggle. A per-message toggle overrides the mode until reload.

## Verification
- `npx vue-tsc -p tsconfig.client.json --noEmit` → no output, exit 0. `npx tsc -p tsconfig.server.json --noEmit` → no output, exit 0. `npm run build:client` → index 1.45 kB, CSS 82.09 kB (14.63 gzip), JS 342.57 kB (115.14 gzip).
- Browser, production build at `:3210` with a seeded group, two channels and a DM: text send; first page 50 → 62 messages with the scroll anchor held; open at an 8-unread divider; failed send + Retry after offline emulation; photo/GIF upload and lightbox (arrows, ESC, GIF swaps to a still while open); real voice notes recorded with the fake mic (attachments 6, 7), play/pause, 1.5×, a second note pauses the first; transcript pending → done → failed → retry; all three modes + override clears on reload; quick/picker reactions and chip tooltip; inline edit + “edited”; delete confirm → tombstone and search exclusion; Ctrl-K search grouped by conversation, conversation/author filters, arrow/Enter jump to message 57, transcript hit with “Transcript” badge; WS killed, a message sent during the gap, resumed exactly once; `session.revoked` → `/login` + live message; ada→bob account switch shows no previous-account rows; `/c/1` → `/?c=1`; a second socket’s typing shows for 6 s and expires; 390×844 one-pane nav/thread/details with no horizontal overflow.
- Screens: `prompts/reports/screens/chat-dark-1440.png`, `chat-light-1440.png`, `chat-390.png`, `chat-390-nav.png`, `chat-search-1440.png` (exact 1440×900 / 390×844).

## Downstream / gaps
- Router is SHELL-owned and has no `/c/:id` record: `url.ts` captures the path before the router is built, then addresses conversations as `/?c=`. Add the record when the router is editable.
- The conversation summary carries no `last_read_message_id`; the divider is derived from `unreadCount`.
- Frames carry no `clientNonce`; the WS echo is claimed by body/attachment match, the REST nonce is authoritative.
- No route returns transcription state: live frames are cached in IndexedDB, so a transcript produced while the page is closed is unknown until the next frame.
- **Server defect:** MediaRecorder WebM has no container Duration and `ffprobe format=duration` is absent → `POST /api/uploads` answers 415 “That recording has no duration”. `webm-duration.ts` patches the EBML Info element client-side; the real fix is deriving duration from packets in `media/transcode.ts`.
- No cold-offline conversation cache (live buffer + reconnecting banner only). `DirectoryPanel`’s ProfileCard stays open behind the new-group dialog; ChatRoot’s mention profile card closes. Login does not render `reason=session_revoked` (the polite region speaks it).
- Unverified: live Klipy search (no key), a public GIF URL (the SSRF guard refuses loopback), the 10-minute cap, MediaRecorder-unsupported file fallback, HEIC, iOS/Safari/Firefox, real OS emoji glyphs.
