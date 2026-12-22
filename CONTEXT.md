# CONTEXT — BrownTown vocabulary

One word per concept. Use these names in code, schema, API and UI copy.

| Term | Meaning |
|------|---------|
| **User** | A registered person. Has a unique handle, a display name, an avatar, a status message and a presence state. |
| **Handle** | Immutable login identifier (`@ada`), lowercase, unique. Used for search and mentions. |
| **Display name** | Free-text name shown in the UI. Editable, not unique. |
| **Presence** | `online` (connected and active), `away` (connected but idle/hidden tab), `offline` (no live connection). Derived, never stored as truth. |
| **Status message** | Short free-text the user sets ("back at 6", "on the train"). Distinct from presence. |
| **Conversation** | Anything messages belong to. Exactly one of three kinds: `dm`, `group`, `channel`. |
| **DM** | Two-member conversation. Created implicitly on first message, or by opening a user's profile. |
| **Group** | Named conversation with an explicit member list, created by any member. |
| **Channel** | Conversation every registered user can see and join; never private. Created by an admin. |
| **Membership** | A user's row in a conversation: role (`owner`/`member`), join time, read cursor, mute/notification preference. |
| **Message** | One posted item in a conversation: text, attachments, or both. Has an author, a send time and a stable id. |
| **Attachment** | A stored file belonging to a message: `image`, `gif` or `voice`. No generic file type in v1. |
| **Voice note** | An attachment recorded in the client, stored as Opus, played inline. |
| **Transcription** | The text produced from a voice note by the STT worker. Belongs to the attachment, not the message. |
| **Transcript mode** | Per-user preference for where transcription text appears: `on-play` (default — revealed while the note plays and 10 s after), `below` (always under the voice note), `hidden` (revealed only by tapping the transcript button). |
| **Channel post** | A message in a channel. Posting rights are per channel (`everyone` or `admins`). |
| **Theme** | A named accent palette applied over `light` or `dark` mode. Persisted per user. |
| **Read cursor** | The last message a member has seen in a conversation; drives unread counts. Not a per-message receipt. |
| **Deleted message** | A message hidden from chat, search, transcripts and media for everyone. The row, body and files are retained server-side and no product surface reveals them. |
| **Mention** | An `@handle` token in message text that links to the profile and flags the conversation unread for that user. |
| **Session** | One signed-in device. Carries a hashed token, a last-used time and a revoke flag; revoking drops its sockets. |
| **Self-conversation** | A user's private conversation with themselves ("notes to self"); pinned, one member, no presence or typing indicator. |
| **Agent** | An admin-created non-human participant with a handle, display name, avatar and description; no password, no sessions, no presence. Messageable like a person, and only speaks in a group when explicitly added and mentioned. |
| **Agent rule** | The per-agent configuration: provider, model, system prompt, context limit, allowed tools, tool-call cap, timeout and output cap. |
| **Agent run** | One invocation: trigger message, tool calls used, status, timing and error. Recorded for the admin console. |
| **Provider** | A configured external service (Klipy, xAI, OpenRouter, Hugging Face, Scrappey) whose token is stored server-side and only decrypted when a call needs it. |
| **Function setting** | The mapping from a product function (transcription, agents, TTS, GIF search, web search) to the provider, model and voice that serves it. |
| **Read aloud** | Speaking a text message through the TTS adapter; one utterance at a time, never attachments. |
| **Activity strip** | The footer above the composer showing who is typing (bouncing dots) or recording (microphone badge) with stacked avatars. |
| **Handle change** | A user renaming their handle when free, once per 48 hours; history resolves by user id. |
| **Agent visibility** | Whether an agent appears in every user's sidebar for DMs, or is hidden and enabled per user. Gates discovery only; conversation members can always interact. |
| **Entitlement** | A per-user feature gate (e.g. `tts_xai`) that an admin opens. Used to try a paid or risky feature on one account before a wider rollout. |
| **Agent usage** | One row per agent run: provider, model, tokens and cost, attributed to the invoking user; drives the daily budget and the dashboard breakdown. |
| **Group owner** | The group's creator and the only member who may remove others or rename the group. Not transferable by members; a site admin can reassign it. An owner who leaves leaves no owner. |
| **Poll** | A question in a conversation with yes/no, fixed or member-added options, single or multiple choice, open until closed or its deadline. |
| **Action** | A named, parameterised change the server can apply (background, topic, flair, voice). Not free-form: only catalogue kinds execute. |
| **Proposal** | A yes/no poll attached to an action; a pass applies it, a failure is recorded and reported. |
| **Token** | The daily allowance (50) that proposals, polls and agent invocations cost; public balance, private ledger. |
| **Ledger** | Append-only grant/spend rows from which the balance is derived; the only source of truth for tokens. |
| **Flair** | A short label a user shows beside their display name; removable by a passed action. |
| **Pin** | A message kept in the conversation's header panel, with pinner and time. |
| **Topic** | One line in a channel header, editable by its owner or an admin. |
| **Suppression** | An action hiding a user's flair for 8 hours; the flair returns automatically at expiry. |
| **Overwrite** | An action replacing a user's flair for 8 hours (10 tokens); the original returns at expiry. |
| **Transfer** | Moving tokens from one user to another through the profile card dialog; two ledger rows, one transaction. |
| **Mini-app** | An installed static web bundle (manifest + files) that runs in a sandboxed iframe inside a conversation. |
| **Session (mini-app)** | One launch of a mini-app in one conversation: players, stakes, pot, state blob, outcome. |
| **Bridge** | Versioned postMessage protocol between a mini-app iframe and the BrownTown host. |
| **Escrow** | Tokens moved out of balances into `game_stakes` for a session; the pot is their sum. |
| **Settlement** | The owner-declared payout list that ends a session, validated by the server and written to balances. |
| **Host** | The BrownTown client that renders the iframe, validates bridge traffic and relays to the server. |
| **Extension** | The unit of optional functionality: a descriptor (id, name, version, dependsOn) plus a server plugin, its client folder and its own migration. Admin-toggleable. |
| **Core** | The closed set of always-on modules (auth, conversations, messages, realtime, media, token ledger, observability, infrastructure) that extensions build on and never edit. |
| **Extension dependency** | An extension id another extension lists in `dependsOn`; it must be enabled to enable the dependent, and disabling it warns (force disables dependents too). |
| **Disabled extension** | Inert and invisible: routes 404 `extension_disabled`, loops stopped, UI hidden — restorable without a restart. |
| **Nub (bulge node)** | A draggable point on the fryer canvas that applies a bulge; click to add or remove, right-click for per-node strength/radius overrides. |
| **Launch input** | The small JSON object a host passes to a mini-app session (`ctx.launch`); the deep fryer gets the draft attachment plus a data-URL image. |
| **Attach (bridge)** | The `attach` method an app uses to hand an image Blob back to the host, which uploads it as a composer draft. |
