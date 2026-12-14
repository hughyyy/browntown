-- 002_pairing.sql — QR device pairing (`D-35`, `FR-41`).
-- Forward-only: 001 stays untouched.
--
-- A pairing request is the short-lived link between a signed-in desktop (which
-- shows a QR code containing the pairing URL) and a device that opens that URL.
-- The person approves on the desktop; the device then claims a normal session.
-- Both the code and the device secret are stored as SHA-256 only, so a database
-- copy cannot be used to complete a pairing.
CREATE TABLE pairing_requests (
  code_hash          TEXT    PRIMARY KEY,
  -- The account being paired. `admin:create`-style soft deletes keep the row.
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at         INTEGER NOT NULL,
  -- The 2-minute window covers the whole flow: open, approve, claim.
  expires_at         INTEGER NOT NULL,
  status             TEXT    NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'approved', 'denied', 'claimed')),
  -- Recorded once, by the first `open`; a second device is refused.
  requester_ua       TEXT,
  -- Masked at write time: only ever shown for "was this from my network".
  requester_ip       TEXT,
  device_label       TEXT,
  device_secret_hash TEXT,
  decided_at         INTEGER,
  claimed_at         INTEGER
);

CREATE INDEX idx_pairing_requests_user ON pairing_requests(user_id);
