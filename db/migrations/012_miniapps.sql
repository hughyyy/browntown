-- 012_miniapps.sql — mini-app framework, upgraded for live multi-player games
-- (`docs/09-miniapps.md`, `D-66`, `D-67`, `FR-64`…`FR-74`). Forward-only.

CREATE TABLE miniapps (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  version       TEXT NOT NULL,
  description   TEXT,
  entry         TEXT NOT NULL,
  icon          TEXT,
  manifest_json TEXT NOT NULL,
  max_stake     INTEGER NOT NULL DEFAULT 20,
  max_payout    INTEGER NOT NULL DEFAULT 0,      -- 0 = at most the pot
  enabled       INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  builtin       INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0,1)),
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  installed_by  INTEGER REFERENCES users(id),
  installed_at  INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE miniapp_channels (
  app_id          TEXT NOT NULL REFERENCES miniapps(id) ON DELETE CASCADE,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  PRIMARY KEY (app_id, conversation_id)
);

CREATE TABLE game_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id          TEXT NOT NULL REFERENCES miniapps(id),
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_id        INTEGER NOT NULL REFERENCES users(id),
  status          TEXT NOT NULL CHECK (status IN ('open','settled','cancelled','abandoned')),
  state_blob      TEXT,
  state_version   INTEGER NOT NULL DEFAULT 0,
  action_seq      INTEGER NOT NULL DEFAULT 0,
  pot             INTEGER NOT NULL DEFAULT 0,
  max_stake       INTEGER NOT NULL,
  max_payout      INTEGER NOT NULL DEFAULT 0,
  payouts_json    TEXT,
  minted          INTEGER NOT NULL DEFAULT 0,
  settled_by      INTEGER REFERENCES users(id),
  settled_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_game_sessions_conversation ON game_sessions(conversation_id, id);
CREATE INDEX idx_game_sessions_status ON game_sessions(status, updated_at);

CREATE TABLE game_players (
  session_id   INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  staked       INTEGER NOT NULL DEFAULT 0,
  private_blob TEXT,
  joined_at    INTEGER NOT NULL,
  PRIMARY KEY (session_id, user_id)
);

CREATE TABLE game_stakes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  amount     INTEGER NOT NULL,
  at         INTEGER NOT NULL
);
CREATE INDEX idx_game_stakes_session ON game_stakes(session_id, user_id);
CREATE INDEX idx_game_stakes_user_at ON game_stakes(user_id, at);

CREATE TABLE game_actions (
  session_id INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL,
  payload    TEXT,
  at         INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE miniapp_kv (
  app_id          TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  key             TEXT NOT NULL,
  value           TEXT NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (app_id, conversation_id, key)
);

-- token_ledger gains the game reasons (SQLite cannot alter a CHECK: rebuild).
CREATE TABLE token_ledger_new (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta    INTEGER NOT NULL,
  reason   TEXT    NOT NULL CHECK (reason IN ('daily_grant','poll_create','action_propose',
                    'agent_invoke','pin','unpin','pin_swap','transfer_out','transfer_in','admin_adjust',
                    'game_stake','game_payout','game_refund')),
  ref_type TEXT,
  ref_id   TEXT,
  at       INTEGER NOT NULL
);
INSERT INTO token_ledger_new (id, user_id, delta, reason, ref_type, ref_id, at)
  SELECT id, user_id, delta, reason, ref_type, ref_id, at FROM token_ledger;
DROP TABLE token_ledger;
ALTER TABLE token_ledger_new RENAME TO token_ledger;
CREATE INDEX idx_token_ledger_user_at ON token_ledger(user_id, at);
CREATE UNIQUE INDEX idx_token_ledger_grant_day
  ON token_ledger(user_id, reason, ref_id) WHERE reason = 'daily_grant';

INSERT INTO governance_settings (key, value, updated_at) VALUES ('game_daily_stake_cap', 50, 0);
