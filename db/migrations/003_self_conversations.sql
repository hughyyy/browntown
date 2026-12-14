-- 003_self_conversations.sql — notes-to-self (`D-36`, `FR-44`).
-- Forward-only: 001 and 002 stay untouched.
--
-- `conversations.kind` grows a fourth value, and SQLite cannot alter a CHECK.
-- The table is therefore rebuilt. The migration runner owns the transaction and
-- foreign keys stay enforced, so dropping the old parent would cascade every
-- child row away (members, messages, mentions, attachments, transcriptions,
-- reactions). Those rows are snapshotted into temp tables first and restored
-- once the new table has taken the name; ids, autoincrement sequence and the
-- FTS rows (which carry no foreign keys) are preserved exactly.
--
-- A partial unique index makes "exactly one notes-to-self conversation per
-- user" a database invariant: it is created by `ensureSelfConversation`.

CREATE TEMP TABLE snap_conversation_members AS SELECT * FROM conversation_members;
CREATE TEMP TABLE snap_messages AS SELECT * FROM messages;
CREATE TEMP TABLE snap_message_mentions AS SELECT * FROM message_mentions;
CREATE TEMP TABLE snap_attachments AS SELECT * FROM attachments;
CREATE TEMP TABLE snap_transcriptions AS SELECT * FROM transcriptions;
CREATE TEMP TABLE snap_reactions AS SELECT * FROM reactions;

CREATE TABLE conversations_next (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL CHECK (kind IN ('dm', 'group', 'channel', 'self')),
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

INSERT INTO conversations_next
  (id, kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at)
SELECT id, kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at
  FROM conversations;

-- Cascades the snapshotted child rows; they are restored below.
DROP TABLE conversations;
ALTER TABLE conversations_next RENAME TO conversations;

INSERT INTO conversation_members SELECT * FROM snap_conversation_members;
INSERT INTO messages SELECT * FROM snap_messages;
INSERT INTO message_mentions SELECT * FROM snap_message_mentions;
INSERT INTO attachments SELECT * FROM snap_attachments;
INSERT INTO transcriptions SELECT * FROM snap_transcriptions;
INSERT INTO reactions SELECT * FROM snap_reactions;

DROP TABLE snap_conversation_members;
DROP TABLE snap_messages;
DROP TABLE snap_message_mentions;
DROP TABLE snap_attachments;
DROP TABLE snap_transcriptions;
DROP TABLE snap_reactions;

-- One notes-to-self conversation per creator; `created_by` never changes because
-- the service refuses to rename, transfer, archive or leave these rows.
CREATE UNIQUE INDEX idx_conversations_self_owner
  ON conversations(created_by) WHERE kind = 'self';
