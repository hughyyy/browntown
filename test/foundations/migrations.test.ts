/**
 * The schema contract: migrations apply exactly once, WAL is on, foreign keys are
 * enforced, and a second open of the same file is a no-op.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "../../src/server/db.js";

const MIGRATION_DIR = fileURLToPath(new URL("../../db/migrations", import.meta.url));
const MIGRATION_COUNT = readdirSync(MIGRATION_DIR).filter((f) => f.endsWith(".sql")).length;

const TABLES = [
  "attachments",
  "conversation_members",
  "conversations",
  "invites",
  "message_mentions",
  "messages",
  "messages_fts",
  "pairing_requests",
  "presence_events",
  "push_subscriptions",
  "reactions",
  "sessions",
  "transcriptions",
  "transcriptions_fts",
  "users",
];

const INDICES = [
  "idx_attachments_message",
  "idx_attachments_uploaded_by",
  "idx_conversation_members_user",
  "idx_message_mentions_user",
  "idx_messages_conversation",
  "idx_pairing_requests_user",
  "idx_sessions_token_hash",
];

test("migrations apply once and enable WAL", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "browntown.db");

  const db = openDatabase({ path });
  assert.equal(db.raw.pragma("journal_mode", { simple: true }), "wal");
  assert.equal(db.raw.pragma("user_version", { simple: true }), MIGRATION_COUNT);
  assert.equal(db.raw.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(db.raw.pragma("synchronous", { simple: true }), 2); // FULL

  const names = db
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((row) => row.name);
  for (const table of TABLES) assert.ok(names.includes(table), `missing table ${table}`);

  const indices = db
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
    .map((row) => row.name);
  for (const index of INDICES) assert.ok(indices.includes(index), `missing index ${index}`);
  db.close();

  // Re-opening an already-migrated file must not re-run the DDL.
  const again = openDatabase({ path });
  assert.equal(again.raw.pragma("user_version", { simple: true }), MIGRATION_COUNT);
  assert.equal(again.get<{ n: number }>("SELECT COUNT(*) AS n FROM users")?.n, 0);

  // Foreign keys are enforced, not just declared.
  assert.throws(
    () =>
      again.run(
        "INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at) VALUES (999, 'x', 1, 1, 2)",
      ),
    /FOREIGN KEY constraint failed/,
  );

  // A DM must carry a pair key, and a group must not.
  again.run(
    "INSERT INTO users (handle, display_name, password_hash, created_at) VALUES ('ada', 'Ada', 'hash', 1)",
  );
  const author = again.get<{ id: number }>("SELECT id FROM users WHERE handle = 'ada'");
  assert.ok(author);

  // Preference columns carry the documented defaults (`D-06`, `D-31`).
  const preferences = again.get<{
    theme: string | null;
    theme_mode: string;
    transcript_mode: string;
  }>("SELECT theme, theme_mode, transcript_mode FROM users WHERE id = ?", author.id);
  assert.deepEqual(preferences, {
    theme: null,
    theme_mode: "system",
    transcript_mode: "on-play",
  });

  // Draft uploads: message_id is nullable, uploaded_by is mandatory.
  const attachmentColumns = again.all<{ name: string; notnull: number }>(
    "PRAGMA table_info(attachments)",
  );
  const attachmentColumn = (name: string) =>
    attachmentColumns.find((column) => column.name === name);
  assert.equal(attachmentColumn("message_id")?.notnull, 0);
  assert.equal(attachmentColumn("uploaded_by")?.notnull, 1);
  assert.throws(
    () =>
      again.run(
        "INSERT INTO attachments (kind, storage_key, mime, bytes, created_at) VALUES ('image', 'draft.webp', 'image/webp', 1, 1)",
      ),
    /NOT NULL constraint failed: attachments.uploaded_by/,
  );
  again.run(
    "INSERT INTO attachments (uploaded_by, kind, storage_key, mime, bytes, created_at) VALUES (?, 'image', 'draft.webp', 'image/webp', 1, 1)",
    author.id,
  );

  assert.throws(
    () =>
      again.run(
        "INSERT INTO conversations (kind, name, created_by, created_at) VALUES ('dm', NULL, ?, 1)",
        author.id,
      ),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      again.run(
        "INSERT INTO conversations (kind, name, dm_key, created_by, created_at) VALUES ('group', 'Team', '1:2', ?, 1)",
        author.id,
      ),
    /CHECK constraint failed/,
  );

  again.close();
});
