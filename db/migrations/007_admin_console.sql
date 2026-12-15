-- 007_admin_console.sql — invite revocation and the admin audit log (`FR-52`, `D-49`, `D-54`).
-- Forward-only: applied after 001–006.
--
-- `revoked_at` lets an admin kill an invite link without deleting the row, so the
-- history of who was invited, by whom and whether it was used stays intact.
ALTER TABLE invites ADD COLUMN revoked_at INTEGER;

-- Append-only record of every admin mutation: who, what, against which target,
-- from which address, when. `detail` is JSON with the non-secret specifics
-- (a token is never written here — `D-50`). `ON DELETE RESTRICT` keeps a row's
-- author referenced; accounts are soft-deleted in this schema.
CREATE TABLE admin_audit (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action   TEXT    NOT NULL,
  target   TEXT,
  detail   TEXT,
  ip       TEXT,
  at       INTEGER NOT NULL
);
