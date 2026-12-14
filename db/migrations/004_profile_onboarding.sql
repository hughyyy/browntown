-- 004_profile_onboarding.sql — first-run profile (`FR-42`) and handle changes (`FR-43`).
-- Forward-only: applied after 001–003 (whatever their highest number is); never edited.
--
-- `onboarded_at` is NULL until the person has been through the first-run profile
-- step, which is what `MeProfile.needsProfile` reports. `handle_changed_at` feeds
-- the 48-hour change cooldown.
--
-- A reservation keeps the previous owner's claim to a handle alive for 72 hours
-- after they move, so nobody can snap up the freed name (`D-38`). Expiry is
-- checked by comparing `reserved_until` with the clock; rows are kept for the audit trail.
ALTER TABLE users ADD COLUMN onboarded_at INTEGER;
ALTER TABLE users ADD COLUMN handle_changed_at INTEGER;

CREATE TABLE handle_reservations (
  handle         TEXT    PRIMARY KEY,
  -- The account that used to hold the handle and may still take it back.
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reserved_until INTEGER NOT NULL
);
