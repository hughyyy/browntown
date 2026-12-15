-- 005_providers.sql — provider tokens and the function map (`FR-52a`, `D-44`, `D-50`).
-- Forward-only: applied after 001–004.
--
-- `token_ciphertext` is the AES-256-GCM envelope built by `providers/crypto.ts`
-- (`v1:<keyId>:<iv>:<tag>:<ciphertext>`, base64url parts). The plaintext never
-- reaches the database and no route returns it (`D-50`). `key_id` is the first
-- eight hex characters of the key that encrypted the row, so a rotated key can
-- tell which rows still need re-encrypting.
CREATE TABLE provider_settings (
  provider         TEXT    PRIMARY KEY,
  token_ciphertext TEXT    NOT NULL,
  key_id           TEXT    NOT NULL,
  updated_at       INTEGER NOT NULL
);

-- Which provider (and model/voice) serves each product function (`D-44`).
-- `local` means the box runs it itself; rows exist only once an admin chooses.
CREATE TABLE function_settings (
  function   TEXT    PRIMARY KEY,
  provider   TEXT    NOT NULL,
  model      TEXT,
  voice      TEXT,
  updated_at INTEGER NOT NULL
);
