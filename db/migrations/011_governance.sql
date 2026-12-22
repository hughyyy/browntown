-- 011_governance.sql — polls, actions, tokens, pins, flair, channel surfaces
-- (`FR-53`…`FR-63`, `D-55`…`D-65`). Forward-only.

ALTER TABLE users ADD COLUMN flair TEXT;
ALTER TABLE conversations ADD COLUMN topic TEXT;
ALTER TABLE conversations ADD COLUMN background_key TEXT;

-- Prices and daily grant (`D-56`, `D-60`): editable from the admin console.
CREATE TABLE governance_settings (
  key        TEXT PRIMARY KEY,
  value      INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO governance_settings (key, value, updated_at) VALUES
  ('daily_grant', 50, 0),
  ('poll_create_cost', 5, 0),
  ('agent_invoke_cost', 5, 0),
  ('pin_cost', 5, 0),
  ('unpin_cost', 5, 0),
  ('pin_swap_cost', 5, 0);

-- Append-only. Balance = SUM(delta) for the current UTC day (`D-55`).
CREATE TABLE token_ledger (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta    INTEGER NOT NULL,
  reason   TEXT    NOT NULL CHECK (reason IN ('daily_grant','poll_create','action_propose',
                    'agent_invoke','pin','unpin','pin_swap','transfer_out','transfer_in','admin_adjust')),
  ref_type TEXT,
  ref_id   TEXT,
  at       INTEGER NOT NULL
);
CREATE INDEX idx_token_ledger_user_at ON token_ledger(user_id, at);
-- One grant per user per UTC day, enforced by the database.
CREATE UNIQUE INDEX idx_token_ledger_grant_day
  ON token_ledger(user_id, reason, ref_id) WHERE reason = 'daily_grant';

CREATE TABLE polls (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_by      INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  kind            TEXT    NOT NULL CHECK (kind IN ('yes_no','fixed','open')),
  choice          TEXT    NOT NULL CHECK (choice IN ('single','multiple')),
  question        TEXT    NOT NULL,
  closes_at       INTEGER NOT NULL,
  closed_at       INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_polls_conversation ON polls(conversation_id, id);

CREATE TABLE poll_options (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id    INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  label      TEXT    NOT NULL,
  added_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_poll_options_poll ON poll_options(poll_id, id);

CREATE TABLE poll_votes (
  poll_id    INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option_id  INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (poll_id, user_id, option_id)
);

CREATE TABLE pins (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id      INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, message_id)
);

-- A suppressed or overwritten flair returns when expires_at passes (`D-62`).
CREATE TABLE flair_overrides (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (kind IN ('suppress','overwrite')),
  flair        TEXT,
  expires_at   INTEGER NOT NULL,
  by_proposal  INTEGER,
  created_at   INTEGER NOT NULL
);

CREATE TABLE actions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT    NOT NULL UNIQUE,
  label        TEXT    NOT NULL,
  description  TEXT,
  parameters   TEXT    NOT NULL DEFAULT '[]',
  default_cost INTEGER NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at   INTEGER NOT NULL
);
INSERT INTO actions (kind, label, description, parameters, default_cost, enabled, updated_at) VALUES
 ('set_channel_background','Set channel background','Replace the channel background image','[{"name":"channelId","type":"conversation"},{"name":"mediaId","type":"media","kind":"image"}]',5,1,0),
 ('clear_channel_background','Clear channel background','Remove the channel background','[{"name":"channelId","type":"conversation"}]',5,1,0),
 ('set_channel_topic','Set channel topic','Change the channel topic','[{"name":"channelId","type":"conversation"},{"name":"topic","type":"text","max":140}]',5,1,0),
 ('set_member_flair','Set member flair','Set a member''s flair','[{"name":"userId","type":"user"},{"name":"flair","type":"text","max":16}]',5,1,0),
 ('suppress_member_flair','Suppress member flair','Hide a member''s flair for 8 hours','[{"name":"userId","type":"user"},{"name":"durationHours","type":"number","default":8}]',5,1,0),
 ('overwrite_member_flair','Overwrite member flair','Replace a member''s flair for 8 hours','[{"name":"userId","type":"user"},{"name":"flair","type":"text","max":16},{"name":"durationHours","type":"number","default":8}]',10,1,0),
 ('set_member_voice','Set member voice','Set a member''s read-aloud voice','[{"name":"userId","type":"user"},{"name":"voice","type":"text","max":32}]',5,1,0);

CREATE TABLE action_proposals (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id       INTEGER NOT NULL REFERENCES actions(id) ON DELETE RESTRICT,
  kind            TEXT    NOT NULL,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  proposed_by     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  params          TEXT    NOT NULL,
  poll_id         INTEGER REFERENCES polls(id) ON DELETE SET NULL,
  status          TEXT    NOT NULL CHECK (status IN ('open','applied','apply_failed','cancelled')),
  error           TEXT,
  executed_at     INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_action_proposals_poll ON action_proposals(poll_id);
