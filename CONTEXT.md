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
| **Attachment** | A stored file belonging to a message: `image`, `gif`, `voice` (or `file`). |
| **Voice note** | An attachment recorded in the client, stored as Opus, played inline. |
| **Transcription** | The text produced from a voice note by the STT worker. Belongs to the attachment, not the message. |
| **Transcript mode** | Per-user preference for where transcription text appears: `below` (always under the voice note), `on-play` (revealed while listening), `hidden` (revealed only by tapping the transcript button). |
| **Channel post** | A message in a channel. Posting rights are per channel (`everyone` or `admins`). |
| **Theme** | A named accent palette applied over `light` or `dark` mode. Persisted per user. |
| **Read cursor** | The last message a member has seen in a conversation; drives unread counts. Not a per-message receipt. |
