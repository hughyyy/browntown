-- 001_init.sql — BrownTown schema (docs/02-architecture.md §3).
-- All timestamps are integer epoch milliseconds, UTC. Never mix formats.
-- Forward-only: append a new migration, never edit this file after it ships.

-- People. `handle` is immutable (no update path exists); `is_active` is the
-- soft-delete for accounts, so rows referenced by history are never removed.
CREATE TABLE users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  handle          TEXT    NOT NULL UNIQUE,
  display_name    TEXT    NOT NULL,
  password_hash   TEXT    NOT NULL,
  avatar_key      TEXT,
  status_text     TEXT,
  -- Per-user display preferences (`D-06`, `D-31`). `theme` is a vuedemonde
  -- theme id (validated at the API boundary), NULL until the user picks one.
  theme           TEXT,
  theme_mode      TEXT    NOT NULL DEFAULT 'system'
                  CHECK (theme_mode IN ('light', 'dark', 'system')),
  transcript_mode TEXT    NOT NULL DEFAULT 'on-play'
                  CHECK (transcript_mode IN ('on-play', 'below', 'hidden')),
  is_admin        INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at      INTEGER NOT NULL,
  last_seen_at    INTEGER
);

-- One signed-in device. `token_hash` is SHA-256 of the 256-bit cookie token;
-- revocation is `revoked_at`, checked on every request and every WS frame.
CREATE TABLE sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  revoked_at   INTEGER,
  user_agent   TEXT
);

-- Single-use account invites (`D-22`). Only the hash of the code is stored.
-- `user_id` makes an invite targeted: redeeming it sets that account's password
-- (the account `admin:create` just made, or a reset for an existing one) instead
-- of creating a new user. NULL means account creation with a caller-chosen handle.
CREATE TABLE invites (
  code_hash  TEXT    PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  used_at    INTEGER
);

-- Anything messages belong to. `dm_key` is min(user_id)||':'||max(user_id) so a
-- pair can only ever have one DM. Channels are readable by every user; the
-- membership row carries unread state, not access.
CREATE TABLE conversations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL CHECK (kind IN ('dm', 'group', 'channel')),
  name        TEXT,
  avatar_key  TEXT,
  post_policy TEXT    NOT NULL DEFAULT 'admins' CHECK (post_policy IN ('everyone', 'admins')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  dm_key      TEXT    UNIQUE,
  created_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at  INTEGER NOT NULL,
  CHECK (kind <> 'dm' OR dm_key IS NOT NULL),
  CHECK (kind =  'dm' OR dm_key IS NULL)
);

CREATE TABLE conversation_members (
  conversation_id      INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                 TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  joined_at            INTEGER NOT NULL,
  last_read_message_id INTEGER,
  muted_until          INTEGER,
  PRIMARY KEY (conversation_id, user_id)
);

-- Soft delete (`deleted_at`) hides a message from every read path while the row,
-- body and media files are retained (`D-10`). Authors are never hard-deleted, so
-- the reference is RESTRICT rather than CASCADE.
CREATE TABLE messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body            TEXT    NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  edited_at       INTEGER,
  deleted_at      INTEGER
);

CREATE TABLE message_mentions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);

-- Bytes land first (message_id NULL), then the message commits with its
-- attachment ids — that keeps a send atomic. `storage_key` never leaves the
-- server; the API exposes /media/:id.
CREATE TABLE attachments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  -- NULL until a message claims the draft upload; claimed in the send txn.
  message_id  INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  -- The account that uploaded the bytes; survives message deletion so drafts
  -- stay attributable. Accounts are soft-deleted (`is_active`), never removed.
  uploaded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  kind        TEXT    NOT NULL CHECK (kind IN ('image', 'gif', 'voice')),
  storage_key TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  bytes       INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  duration_ms INTEGER,
  created_at  INTEGER NOT NULL
);

-- Belongs to the attachment, not the message. Claimed by a single
-- UPDATE ... WHERE status = 'pending' RETURNING * so a second worker is safe.
CREATE TABLE transcriptions (
  attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  status        TEXT    NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'done', 'failed')),
  text          TEXT,
  language      TEXT,
  engine        TEXT,
  model         TEXT,
  confidence    REAL,
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  started_at    INTEGER,
  finished_at   INTEGER
);

CREATE TABLE reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

-- Rolling presence transitions, kept for the "last seen" line only; pruned at
-- 7 days. Live presence is derived from sockets, never stored as truth.
CREATE TABLE presence_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state   TEXT    NOT NULL CHECK (state IN ('online', 'away', 'offline')),
  at      INTEGER NOT NULL
);

-- v2 (Web Push deferred, `D-32`). Present so the schema never needs an ALTER.
CREATE TABLE push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT    NOT NULL UNIQUE,
  keys       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

-- Full-text index over message text only. The row is deleted on soft delete,
-- so deleted text never returns in search.
CREATE VIRTUAL TABLE messages_fts USING fts5(
  body,
  message_id UNINDEXED,
  tokenize='porter unicode61'
);

-- Full-text index over voice-note transcripts. The STT worker inserts a row
-- when a transcription completes; search unions this with messages_fts, so
-- transcript text is searchable in every transcript mode (`D-26`).
CREATE VIRTUAL TABLE transcriptions_fts USING fts5(
  text,
  attachment_id UNINDEXED,
  tokenize='porter unicode61'
);

CREATE INDEX idx_messages_conversation ON messages(conversation_id, id);
CREATE INDEX idx_conversation_members_user ON conversation_members(user_id);
CREATE INDEX idx_message_mentions_user ON message_mentions(user_id);
CREATE UNIQUE INDEX idx_sessions_token_hash ON sessions(token_hash);
CREATE INDEX idx_attachments_message ON attachments(message_id);
CREATE INDEX idx_attachments_uploaded_by ON attachments(uploaded_by);
