# Dispatch W2-G — CHAT-UI: the conversation surface

Read `prompts/context-block.md`, `prompts/reports/w1-shell.md`,
`prompts/reports/w1-chat-server.md`, `prompts/reports/w1-media.md`, then
`docs/01-requirements.md` §5–§7 and `CONTEXT.md`. You build the part people actually use:
messages, composer, voice, transcripts.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~180k in / 55k out, 4–6 h
- Why this tier: voice/transcript interaction and optimistic state are the product's
  hardest UI; the defaults decide whether it feels like a chat app or a demo
- Outputs: `src/client/chat/**`, `prompts/reports/w2-chat-ui.md`, screenshots

## Target

Own exactly: `src/client/chat/**`. CHAT-UI replaces the body of
`src/client/pages/ChatPage.vue` with a one-line import of its shell — that single edit is
allowed; everything else under `src/client` (layout, theme, api, router, settings) is
SHELL's and read-only. Server code is read-only.

## Change

1. `ChatPage` wiring — conversation header (name, avatar, presence for DMs, members button,
   channel post policy badge), message pane, composer. Route `/` and `/c/:id` both open
   the last conversation or the empty state.
2. `MessageList` — grouped by author within 5 minutes, day separators, date/time in local
   format, unread divider from `last_read_message_id`, infinite scroll upward (cursor
   `before`), jump-to-unread and jump-to-message by id after a search hit. Optimistic
   send: pending bubble with a spinner, failure with retry, then reconciliation on
   `message.new` using `clientNonce`.
3. `Composer` — textarea autosize, Enter sends / Shift+Enter newline, emoji picker with
   search and recents, attachment button (image/GIF), drag-drop and paste-image, `@`
   autocomplete from conversation members with arrow/Enter selection, char counter at
   7,500, disabled state while a channel's policy forbids posting, and a voice button.
4. `VoiceRecorder` — press to start, live duration + level meter (WebAudio), press to stop
   and send, explicit cancel, 10-minute cap, upload progress; `MediaRecorder` with
   `audio/webm;codecs=opus` and a clear error when unsupported.
5. `VoicePlayer` — play/pause, seek on a waveform, duration, 1×/1.5×/2×, one-note-at-a-time,
   and waveform peaks computed client-side with `decodeAudioData` then cached in
   IndexedDB keyed by attachment id (no server change). Fall back to a plain seek bar
   when decoding fails.
6. `Transcript` — the three modes from `D-26` (`on-play` default: visible while playing and
   10 s after it ends or pauses; `below`: always under the bubble; `hidden`: only via the
   toggle), a per-message toggle that always wins for that message until reload, a
   shimmer while `pending`/`running`, `Transcription unavailable` + retry on `failed`, and
   live updates from `transcription.updated`. Transcript text is selectable and searchable
   by the browser.
7. `MessageActions` — hover/focus menu: react (fixed set + picker), edit inline (own text
   only, "edited" marker), delete with confirm ("Delete for everyone"), and a tombstone
   render for `deleted_at` (`D-10`). Reaction chips aggregate with counts and a tooltip of
   who reacted.
8. `Typing` — subtle indicator under the composer, throttled client-side to one `typing`
   frame per 3 s, hidden in channels.
9. `SearchOverlay` — ⌘K/Ctrl-K, debounced `GET /api/search`, grouped results with snippets,
   conversation filter, keyboard navigation, jumps to the message.
10. `ImageViewer` — lightbox with arrows, ESC, focus trap, alt text; GIFs animate inline
    and pause when the viewer opens.
11. Realtime client — one WS connection per session: reconnect with exponential backoff
    (1 s → 30 s), resume by fetching `after` the last known message id, `presence.changed`,
    `read.updated`, `typing`, `session.revoked` (route to `/login` with a message),
    `message.*`, `transcription.updated`. All frames typed from `src/shared/protocol.ts`.
12. Accessibility: message list as a list with `aria-live="polite"` for incoming messages,
    every icon button labelled, composer labelled, focus returns after dialogs, reduced
    motion respected, usable at 390 px.

## Constraints

- No new dependencies, no server edits, no theme work.
- Do not edit `src/shared/**`; if a frame or field is missing, note it in the report.
- Do not run `npm test` (server streams own that); use
  `npx vue-tsc -p tsconfig.client.json --noEmit` and `npm run build:client`.

## Acceptance

Typecheck + client build output, then a browser pass against the running server with a
seeded conversation: send a text message, send a voice note (real recording), watch the
transcript appear and flip all three transcript modes, react, edit, delete, search for a
word, and reconnect from a killed WS. Capture 1440×900 light and dark, and 390×844, into
`prompts/reports/screens/chat-*.png`. Write `prompts/reports/w2-chat-ui.md` with the
component map, the WS lifecycle, and the transcript state table.
