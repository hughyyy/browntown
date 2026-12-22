-- 013_miniapp_session_input.sql — optional launch input stored on a session
-- (`docs/09-miniapps.md` §15, `docs/12-deepfry.md` §4.1, `FR-85`, `D-70`).
-- Nullable JSON object ≤ 1 KB, validated by the service and delivered as
-- `ctx.launch`; existing sessions keep NULL. Forward-only.

ALTER TABLE game_sessions ADD COLUMN input_json TEXT;
