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

## Delta — 2026-12-14 (owner changes: browser Klipy, details control)

**GIF search** — `chat/gifs.ts` is the browser provider: request/response shapes, format preference, fixed attribution, 5-minute/200-entry cache and 5 s timeout mirror the retired `src/server/gifs/provider.ts`; `loadGifService()` reads `GET /api/config`, returns no provider for `apiKey: null`, an unreadable config or a non-Klipy provider, and `createKlipyProvider()` calls `${baseUrl}/v2/{featured,search}` directly with the key (`credentials: omit`, no referrer). `GifPanel` uses trending/search from it (no `/api/gifs/search` anywhere), filters previews through the config's `imageHosts`, and names the unavailable reason; a picked GIF still mirrors via `POST /api/uploads/gif-url`. `GifTile` gained a `preview` variant for provider thumbnails; its message variant is unchanged.

**Details aside** — the nav footer button and styles are gone from `AppShell`. The header's members button (`#thread-members-toggle`, `aria-controls="thread-aside"`) opens/closes the aside on desktop and opens it on narrow, where `asideOpen` now reflects the aside pane. The aside has a `DETAILS` header and an X (`Close details`) that closes it and returns focus to the members button on both layouts; the narrow aside's old “← Conversations” button is gone (the thread's back button remains).

Also fixed: hidden message action bars sat over the sticky header and stole its clicks. The header is now above them (z-index 10) and hidden bars are `pointer-events: none`; tap/focus still reveals them.

**Verification**
- `npx vue-tsc -p tsconfig.client.json --noEmit` → exit 0; `npx tsc -p tsconfig.server.json --noEmit` → exit 0; `npm run build:client` → 83.42 kB CSS / 353.20 kB JS (14.75 / 118.38 gzip); `npm run build:server` → 148.2 kB.
- Built server at `:3210`: `GET /api/config` answers `{gifs:{provider:"klipy",apiKey,baseUrl,imageHosts},version}`; the old `GET /api/gifs/search` is 404. With `KLIPY_API_KEY=test-key` and intercepted Klipy fixtures: 3 trending tiles, 1 “falcon” result; request URLs carried `key=test-key`, `limit=24`, `media_filter`, `contentfilter=medium`, `q=falcon`; previews came from `static.klipy.com`; a pick mirrored through `/api/uploads/gif-url`; no `/api/gifs/search` request. Without a key the panel says “GIF search isn't configured on this server…”, disables search, makes no Klipy call, and keeps the paste-link path.
- 1440: footer absent; X closes the aside and focus lands on `#thread-members-toggle`; the members button reopens it; `aria-expanded`/labels follow. 390: thread starts with the aside absent (`aria-expanded=false`); members opens the aside, X returns to the thread with focus on the button; no horizontal overflow.
- Screens: `chat-details-1440.png`, `chat-390-aside.png`, `chat-390.png`, `chat-390-nav.png`, `chat-details-390.png`, `chat-gif-1440.png`, `chat-gif-search-1440.png`, `chat-gif-unavailable-390.png`; refreshed `chat-dark-1440.png` / `chat-light-1440.png` (footer gone).
- Not verified: a live Klipy key/CORS round trip (fixtures sufficed; the adapter sends `credentials: omit` and `no-referrer`), and Klipy's rate limits. No server edits by this stream; `/api/config` and the provider deletion came from the server stream.

## Delta — routes and attachment transcription (2026-12-14)

**Routes adopted.** `url.ts` deleted. `/c/:id` is read from `route.params.id`; list/search/DM/group opens push `/c/<id>`; `/` opens the remembered conversation (URL stays `/`) or the empty state; Back/Forward are handled by the same route watcher. No `?c=` remains. Verified `/c/1` and `/c/2` deep links; click bob → `/c/4`; Back → `/c/1`; Forward → `/c/4`; `/` → remembered 4 at URL `/`; every `location.search` empty.

**Attachment transcription.** REST message views now carry `attachments[].transcription` (`{status,text,language,confidence}|null`); `MessageView`/`MessageAttachment` mirror the server's `MessageView`. Every page/send/edit/reaction response feeds it into the transcript store and writes the IndexedDB cache; WS `Message` frames adopt the existing transcription by attachment id; `transcription.updated` frames patch status/text and keep the REST language/confidence; a live frame stays newer than later REST snapshots while the snapshot fills missing metadata. Done transcripts show language + confidence.

**Verified.** `vue-tsc` 0, server `tsc` 0; client 86.26 kB CSS / 377.59 kB JS (15.13 / 126.68 gzip); server 161.8 kB. Browser with an empty IndexedDB and a WS frame recorder: `/c/1` first load received only `hello` and rendered attachment 6's transcript “The falcon is still on schedule.” with “English 92% confidence”; the cache then held the record. A synthetic `transcription.updated` replaced the text and kept the metadata. Screenshot `prompts/reports/screens/chat-transcript-first-load.png` (1440×900).
Not verified: a real STT worker's live frame (none runs here); the synthetic frame exercises the same path. No server or `src/shared` edits.


## Delta — group membership UI (D-53/D-54; 2026-12-14)

- `ConversationDetails`: Add members for every member; Remove only for the group's owner (`summary.role === "owner"`), never on the reader's own row; Leave group on every member's own row; the role badge reads “Group owner”; no promotion control. Remove and Leave use confirm dialogs with inline errors. Leave posts `/leave`, drops the conversation from the store/list, routes `/`, and closes the details (nav on narrow).
- `AddMembersDialog`: directory search excluding current members and self, reachable from every member's details.
- `NewGroupDialog`: members optional; Create is enabled with just a name; copy says people can be added later.
- Store: `addMembers`/`removeMember`/`leaveGroup` merge the server summary, remove the left group locally, clear its window, and refresh lists.

Verified: `vue-tsc` 0, server `tsc` 0; client 89.61 kB CSS / 385.82 kB JS (15.49/128.89 gzip); server 166.5 kB. Browser: created “Solo club” with zero members (Create enabled, hint present); owner saw Add + Remove for bob, Leave group on their own row, “Group owner”; bob (plain member) saw Add, zero Remove controls, and added carol; bob was made a site admin and reloaded — still no Remove (site-admin removal logic removed); bob left, “Solo club” disappeared from his list, URL `/`, empty state. DB after: Solo club remains with ada (owner) + carol (member), bob absent.
Not verified: no admin console or metadata screen (out of scope, FR-52 later); no promote UI exists. No server or `src/shared` edits.

## Delta — onboarding, handles, notes to self, activity (FR-42/43/44/48; 2026-12-14)

- **FR-42** `ProfilePage` at `/profile` reuses the Profile/Appearance/Voice settings sections, with “Continue to chat” and “Skip for now”; both POST `/api/me/onboarded`. The router guard sends signed-in accounts with `user.needsProfile` to `/profile` once; login and invite accept both land there. ProfileSection's stale “handle is permanent” copy now points at Settings.
- **FR-43** Settings → Handle shows `@current`, validates 3–32 lowercase letters/digits/underscores, and posts `/api/me/handle`. 409 `handle_taken` is inline; 429 `handle_cooldown` reads `retryAfter` from the body/header, shows the local availability date, disables the field and persists it per account. A successful change updates the session and the device's remembered login handle. `ApiError` now carries `retryAfter`.
- **FR-44** Notes to self (`kind: "self"`) is pinned above the conversation list with the reader's avatar, titled “Notes to self”, and opens normally. Typing and recording frames are suppressed, the activity strip is not rendered, and details show no presence, add, remove or leave controls.
- **FR-48** `ActivityStrip` above the composer for DMs/groups: up to three avatars with bouncing dots or a microphone badge, `+N` beyond, text form, self excluded, entries expire on `until`. `VoiceRecorder` emits recording true on start and false on stop/cancel/error/unmount; the composer relays the WS frame and refreshes it every 4 s while recording.
- Store: `activity` state and `setRecording`; typing/recording are dropped for channels and notes to self; the old `TypingIndicator` is gone.

Verified: client `vue-tsc` 0, server `tsc` 0; client 91.72 kB CSS / 396.08 kB JS (15.83/131.42 gzip); server 175.8 kB. Fresh server at `:3210` (the pre-existing test DB failed migration 003 with `UNIQUE constraint failed: attachments.id`; server-side, untouched). Browser: ada login → `/profile` → Continue → `/` with `needsProfile:false`; dave accepted an invite → `/profile` → Continue → chat; Handle: `carol` → 409 inline, `ada2` success (header and field), `ada3` → 429 with “again on Dec 16, 2026, 4:16 PM”, field disabled and persisted across reload; Notes to self pinned first with the reader's avatar, sent a note with no typing/recording frames and no activity strip, details without add/leave; activity strip from bob's real typing/recording frames showed dots/mic and the text, vanished after 7 s, a synthetic four-person mix showed 3 avatars + “+1” and excluded the reader; fake-mic recording emitted true on start, true again at 4 s, false on cancel, and true/true/false on stop-and-send, with the voice note uploaded.
Not verified: the Skip button path (same handler as Continue), a real four-member burst (the +N case was synthetic), and admin handle-cooldown exemption. No server or `src/shared` edits.

## Delta — admin console shell, providers and functions (FR-52a; 2026-12-14)

- `/admin` routes use `AdminLayout` with Providers and Functions; the left nav reserves Users, Invites, Agents, Usage, Export, Audit and Logs as disabled “Soon” entries. A `requiresAdmin` guard sends non-admins to `/admin/forbidden` (403 page). Settings shows an Admin entry only when `me.user.isAdmin`.
- Providers: five cards with configured/absent, `•••• last4`, updatedAt, a password-style token field, Save and Remove. Tokens stay write-only; `503 token_encryption_unavailable` is named inline. Uses the server's real `GET /api/admin/providers`, `PUT/DELETE /api/admin/providers/:provider`.
- Functions: transcription, agents, tts, gifs and web_search rows with a provider select (the five, plus `local` for transcription/tts; a stored value outside that set stays selectable), model and voice fields, and a Save per row. Uses the real `GET /api/admin/functions`, `PUT /api/admin/functions/:function`.
- The admin API helper normalizes the direct array/status responses and maps 403/503/validation errors for the screens.

Verified: client `vue-tsc` 0, server `tsc` 0; client 97.87 kB CSS / 411.01 kB JS (16.63/135.83 gzip); server 187.6 kB. Browser with the CLI-created admin ada2: Settings Admin → `/admin/providers`; five cards; saved a Klipy token (Configured, ends •••• 1234, updated time), then removed it (Not configured); Functions showed the five defaults, changed Agents to OpenRouter + a model and it persisted across reload; after restarting the server without `TOKEN_ENC_KEY`, a provider Save showed “Token storage is unavailable…” inline; non-admin carol had no Admin link and `/admin` landed on the 403 page. Screens: `admin-providers-1440.png`, `admin-functions-1440.png`, `admin-forbidden-1440.png`, `admin-providers-503-1440.png`.
Not verified: the reserved future admin screens, live provider API validation (tokens are stored as entered), and key rotation. No server or `src/shared` edits.



## Delta — admin console screens (FR-52a; 2026-12-15)

- Users (`AdminUsersPage.vue`): debounced server search (`?q=&limit=50`, 64-char input cap), avatar + display name + `@handle`, role/active badges, relative last seen with an exact-time title. Promote/demote; deactivate/activate behind `AdminDialog` confirmation; reset-link mints `{url,expiresAt}` and shows it for copying. The signed-in admin's own role and active controls are disabled; the server remains the authority.
- Invites (`AdminInvitesPage.vue`): state is derived from `usedAt`/`usedByHandle`/`revokedAt`/`expiresAt`; create uses `POST /api/invites` and shows the returned URL/expiry for copying; revoke uses `DELETE /api/admin/invites/:id` behind confirmation. Used/revoked/expired rows have no revoke action.
- Audit (`AdminAuditPage.vue`): newest-first, 50 per page, "Load older entries" with `before=<last at>`, columns actor/action/target/IP/time. The normalizer accepts the server's `actorHandle` and clamps out-of-range timestamps to "—" so a bad row cannot blank the screen.
- Logs (`AdminLogsPage.vue`): `GET /api/admin/logs?limit=500`, client-side level filter, pino numeric levels mapped to names, auto-scroll to the newest line, refresh. The `<pre>` is keyboard-scrollable.
- Export (`AdminExportPage.vue`): `GET /api/admin/export` → JSON blob download named `browntown-export-YYYY-MM-DD.json`; shows the resulting size.
- Shared: `AdminDialog.vue` (native modal, Escape/backdrop, explicit return-focus including rows replaced by a mutation), `clipboard.ts` (async Clipboard API + selected-input/`execCommand` fallback), API normalizers and view types in `api.ts`/`types.ts`; nav links and five child routes in `AdminLayout.vue`/`router.ts`. Desktop tables reflow to labelled cards at ≤640 px; tables/logs are focusable scroll regions.
- Files added: `AdminUsersPage.vue`, `AdminInvitesPage.vue`, `AdminAuditPage.vue`, `AdminLogsPage.vue`, `AdminExportPage.vue`, `AdminDialog.vue`, `clipboard.ts`. Providers and Functions are unchanged.

Verified: `npx vue-tsc -p tsconfig.client.json --noEmit` → 0; `npx tsc -p tsconfig.server.json --noEmit` → 0; `npm run build:client` → 111.39 kB CSS / 438.59 kB JS (17.95/143.48 gzip). Browser pass against a fresh SQLite DB on `:3210` with a CLI-created admin: users search (`carol` → 1 row, `zzz` → empty), self controls disabled, promote/demote carol, deactivate → confirm → `Deactivated` → activate, reset-link minted/copied; invite create → copy → revoke, with active/used/revoked states in the table; audit rendered and loaded an older page after seeding 65 rows (the `before=at` cursor returned 15 more); logs filter Error/Warn/Info (0/0/500 lines), auto-scrolled to the newest line and refreshed; export downloaded a 3.2 kB JSON with `users`, `invites`, `conversations`, `providers`, `functions`; carol (non-admin) got 403 on `/api/admin/users` and the `/admin/forbidden` page; no page or console errors on the five screens at 1440.
Screens: `admin-{users,invites,audit,logs,export}-1440.png`, the same `-dark-1440` and `-390` variants (1440×900 / 390×844). Existing `admin-forbidden-1440.png`, `admin-providers-1440.png`, `admin-functions-1440.png` remain.
Not verified: the expiry badge flipping by real elapsed time (state logic only), reset-link redemption, a focused non-headless clipboard, >50 users, and concurrent admin mutations. No server, `src/shared`, dependency or docs edits; the only files outside `src/client/admin/**` are the five route entries in `src/client/router.ts` (needed to reach the screens) and this report/screens. The temporary admin DB is deleted after the pass.

## Delta — agents UI (FR-49, FR-52a; 2026-12-15)

- **Admin Agents** (`AdminAgentsPage.vue`, `AdminAgentDialog.vue`): table of handle/display name, provider, model, public and enabled/active state, refresh and New agent. The dialog covers handle, display name, provider, model, system prompt, all three tools, context limit, max tool calls, timeout, max output tokens, public and enabled. Create with Enabled off uses POST then PATCH; edit PATCHes every config field; the handle stays read-only. Deactivation is the DELETE soft delete behind `AdminDialog` confirmation. The runs panel uses `GET /api/admin/agent-runs?limit=25` and shows agent, conversation, status, tool calls, input/output tokens, cost and start time; refresh and empty/error states included.
- **Directory/profile**: `DirectoryUser` carries the server's extra `kind`; directory rows, the profile card, DM header/list/details and message authors show `Agent` (badge) and agents pass `presence: null`, so no dot/status. The existing Message action uses `chat.openDm(user.id)` → `POST /api/conversations {kind:"dm",userId}`; the directory's own profile card now closes before opening the DM.
- **Messages**: `KnownPerson` gained the optional kind; `/api/users/:id` is fetched once even when a summary seeded the person. A first message by an agent in a DM (or group) shows its name plus the small `AGENT` badge. Conversation headers, lists and details suppress agent presence and label them.
- **Admin nav**: Agents is first, ahead of Providers; Usage remains the only reserved item. `src/client/router.ts` gains `/admin/agents`.
- API: agent/run normalizers in `admin/api.ts`, view types in `admin/types.ts`; `AgentBadge.vue` is the shared marker.
- Files added: `AdminAgentsPage.vue`, `AdminAgentDialog.vue`, `directory/types.ts`, `ui/AgentBadge.vue`.

Verified: client `vue-tsc` 0; server `tsc` 0; `npm run build:client` 120.03 kB CSS / 459.49 kB JS (19.00/149.08 gzip). Fresh SQLite DB on `:3210` with a CLI-created admin: created Ranger through the dialog with provider OpenRouter, model, prompt, 30-message context, three tools, 3 tool calls, 45 s timeout, 1,200 output tokens, public + enabled — all persisted; edited the model/context/tool set and saved; created a disabled agent to exercise the create+disable path (row `Disabled`); deactivated Ranger with confirmation (row `Deactivated`, focus returned to Refresh); runs panel showed a real `failed` run triggered by a UI message (`provider_token_missing`, no provider token configured) and a seeded `done` run with tool calls/tokens/cost. Directory search showed `1 agent`, the Agent badge and zero presence dots; the profile card showed Agent with no presence line; Message opened `/c/<id>`; a seeded agent-authored reply rendered `Scout AGENT` next to the author. No page or console errors on `/admin/agents`, `/` or `/c/1` at 1440.
Screens: `admin-agents-1440.png`, `admin-agents-dark-1440.png`, `admin-agents-dialog-1440.png`, `admin-agents-390.png`, `agents-directory-1440.png`, `agents-profile-1440.png`, `agents-thread-1440.png` (1440×900 / 390×844).
Not verified: a successful model response (no provider token), group-chat mention behavior, private-agent grants, and a grouped follow-up message's badge (the first author line carries it). No server, `src/shared`, dependency or docs edits. Temporary agents/database deleted after the pass.
