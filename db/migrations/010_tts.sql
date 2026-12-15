-- 010_tts.sql — read-aloud voice settings and the per-user gate (`FR-46`, `FR-47`,
-- `D-40`). Forward-only: applied after 001–009.
--
-- `tts_voice` is the account's chosen voice personality, stored as a provider
-- voice id (NULL means "the provider's default"). It is inert while the account's
-- `tts_xai` gate is closed: the selector does not render, and `/api/tts/voices`
-- reports `entitled: false`, so the client stays on the browser engine.
--
-- `autoplay_voice` is the in-player voice-note autoplay toggle (`D-39`), stored on
-- the account so every device agrees. It is a separate column from the transcript
-- preference because it belongs to the media player, not to transcripts.
ALTER TABLE users ADD COLUMN tts_voice TEXT;
ALTER TABLE users ADD COLUMN autoplay_voice INTEGER NOT NULL DEFAULT 1
  CHECK (autoplay_voice IN (0, 1));

-- Entitlement gate (`D-40`): a feature exists only for the accounts an admin
-- enabled it for. `tts_xai` is the only row written today; admins may enable
-- themselves, which is how the owner tries a paid voice before a wider rollout.
CREATE TABLE user_features (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature    TEXT    NOT NULL,
  enabled_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, feature)
);
