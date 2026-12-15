-- 008_agents.sql — agents as contactable participants (`FR-49`, `D-41`, `D-48`).
-- Forward-only: applied after 001–006.
--
-- An agent is a `users` row, so messages, mentions, FTS and reactions keep one
-- author FK. The row carries `kind = 'agent'` and a random password hash that
-- nobody knows (there is no login path for agents); the `agent_configs` row is
-- the model/prompt/caps, and `agent_access` grants a private agent to a person.
-- A plain ALTER is enough for `kind`: the CHECK only widens, no table rebuild.
ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'person'
  CHECK (kind IN ('person', 'agent'));

CREATE TABLE agent_configs (
  user_id           INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider          TEXT    NOT NULL,
  model             TEXT    NOT NULL,
  system_prompt     TEXT    NOT NULL,
  context_limit     INTEGER NOT NULL DEFAULT 20,
  tools             TEXT    NOT NULL DEFAULT '["read_conversation"]',
  max_tool_calls    INTEGER NOT NULL DEFAULT 2,
  timeout_ms        INTEGER NOT NULL DEFAULT 60000,
  max_output_tokens INTEGER NOT NULL DEFAULT 800,
  is_public         INTEGER NOT NULL DEFAULT 1,
  enabled           INTEGER NOT NULL DEFAULT 1,
  updated_at        INTEGER NOT NULL
);

-- Per-user enablement while an agent is private (`D-48`); a public agent needs
-- no rows here. The PK is the lookup the directory and profile checks use.
CREATE TABLE agent_access (
  agent_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled_at    INTEGER NOT NULL,
  PRIMARY KEY (agent_user_id, user_id)
);
