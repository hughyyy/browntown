-- 009_agent_runs.sql — the agent invocation queue and its audit trail (`FR-50`, `FR-51`).
-- Forward-only: applied after 001–008.
--
-- One row per (trigger message, agent): the unique constraint is what makes a
-- double mention or a retried enqueue harmless. A run is claimed with
-- `UPDATE ... WHERE status = 'pending' ... RETURNING` so a second process can
-- never take the same row. Tokens and cost are recorded even when the provider
-- reported no price (`cost_micros` 0); the daily budget sums this column.
CREATE TABLE agent_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id   INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  trigger_message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  invoked_by        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status            TEXT    NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
  tool_calls        INTEGER NOT NULL DEFAULT 0,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  cost_micros       INTEGER NOT NULL DEFAULT 0,
  error             TEXT,
  started_at        INTEGER NOT NULL,
  finished_at       INTEGER,
  UNIQUE (trigger_message_id, agent_user_id)
);

CREATE INDEX idx_agent_runs_status ON agent_runs(status, id);
