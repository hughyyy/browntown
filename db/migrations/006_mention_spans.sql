-- 006_mention_spans.sql — where each `@handle` sits in a message (`D-52`, `FR-43`).
-- Forward-only: 001–004 and any 005 stay untouched.
--
-- `message_mentions` says *who* a message mentions (and drives unread); this
-- table says *where* the token is, so the client can render the current handle
-- as a link without re-parsing text it may have changed. Offsets are JS string
-- indices into `messages.body`: `start` is the `@`, `length` includes it.
CREATE TABLE message_mention_spans (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start      INTEGER NOT NULL,
  length     INTEGER NOT NULL,
  PRIMARY KEY (message_id, start)
);
