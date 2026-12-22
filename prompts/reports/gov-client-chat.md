# Client — chat governance report (`feat/client-chat`)

## Landed

- `src/client/chat/governance.ts`: shared reactive caches + API calls for polls
  (`/conversations/:id/polls`, `/polls/:id/{votes,options,close}`), pins
  (`/conversations/:id/pins`, `/messages/:id/pin`), channel surface
  (`/conversations/:id/surface`), flair (`/users/:id/flair`, `PATCH /api/me/flair`),
  and tokens (`/tokens/user/:id`, `POST /api/tokens/transfer`), with request
  dedupe, error-code copy (`insufficient_tokens`, `pin_limit`, `poll_closed`, …)
  and `resetGovernance()` on account switch.
- Polls (`PollsPanel.vue`, `PollCard.vue`, `PollCreateDialog.vue`): collapsible
  strip under the group header; question/kind/choice/options/duration create
  dialog showing 5-token cost; yes/no, fixed and open polls; single/multiple
  voting; open-poll add-option; Close for creator/owner/admin; live `poll.updated`
  refresh wired through `store.applyFrame`; 409 `insufficient_tokens` gets a
  poll-specific message.
- Pins: Pin/Unpin button in `MessageActions` with 5-token aria/title copy,
  pinned marker in message meta, inline pin error, and a header pinned panel
  (`ConversationHeader.vue`) listing pins with pinner/time and jump-to-message;
  pins refresh on `message.updated`/`message.deleted` frames and when opened.
- Surface: channel topic line in `ConversationHeader`; channel background image
  behind `.thread` under a `color-mix(var(--surface-1) 86%, transparent)` scrim;
  both fetched only for `channel` conversations and absent in groups/DMs.
- Flair: `FlairBadge.vue` beside message author names and roster members, cached
  via `/api/users/:id/flair`; `ProfileSection.vue` gains a ≤16 input saving via
  `PATCH /api/me/flair`.
- Tokens: `ChatProfileCard.vue` (used by ChatRoot) shows flair and public balance
  and opens `SendTokensDialog.vue` (amount → confirm → transfer, inline errors).
- Verification: `npx vue-tsc -p tsconfig.client.json --noEmit` and
  `npm run build:client` pass. Browser smoke against a temporary mock API
  (governance server plugins are not in this worktree): polls vote/add/close,
  live `poll.updated` refresh from a server-side change, pin/unpin + panel jump,
  channel topic/background, flair save, balance + transfer. Screenshots in
  `prompts/reports/screens/` (gitignored, on disk): `chat-group-flair-pins.webp`,
  `polls-panel.webp`, `poll-create-dialog.webp`, `pins-panel.webp`,
  `channel-surface.webp`, `profile-card-tokens.webp`,
  `send-tokens-confirm.webp`, `settings-flair.webp`.

## Stubbed / limits

- Pin replacement at the 5-pin cap is not offered in the UI; a 409 `pin_limit`
  is surfaced as a clear message (no `replaceMessageId` picker).
- Flair suppression/override and surface editing (topic/background upload) are
  read-only display here; no edit routes are called.
- `src/client/directory/ProfileCard.vue` is outside this stream's owned paths and
  was not edited, so the profile card opened from the directory panel does not
  show flair/balance/Send tokens; the chat-surface profile card (`ChatProfileCard.vue`)
  does.

## Downstream notes

- `src/client/chat/store.ts` now handles the `poll.updated` server frame and
  refreshes pins on message update/delete; governance caches reset with
  `resetState()`.
- Costs in UI copy are the 5-token defaults (`POLL_COST`, `PIN_COST`,
  `UNPIN_COST`, `PIN_SWAP_COST` in `governance.ts`); no user route exists to read
  configured prices, so admin-configured prices will not change the label.
- `ChatRoot.vue` imports `ChatProfileCard.vue` instead of the directory card;
  `ConversationDetails.vue` and `MessageItem.vue` embed `FlairBadge`.
