/**
 * Consistent online snapshot of the live database (`D-16`).
 *
 *   node dist/server/snapshot.js data/backups/db-20260101T000000Z.db
 *
 * Uses SQLite's `VACUUM INTO`, which reads through the WAL and writes a fresh,
 * fully-formed database file — safe while the server keeps writing. The path is
 * resolved against the working directory, so run it from `/app` in the image.
 * Exits non-zero without touching the destination when the source is missing.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const target = process.argv[2];
if (!target) {
  console.error("usage: snapshot.js <output.db>");
  process.exit(2);
}
const source = resolve(process.env.DATABASE_PATH ?? "data/browntown.db");
if (!existsSync(source)) {
  console.error(`snapshot: no database at ${source}`);
  process.exit(1);
}
const out = resolve(target);
mkdirSync(dirname(out), { recursive: true });

const db = new DatabaseSync(source);
try {
  db.exec(`VACUUM INTO '${out.replaceAll("'", "''")}'`);
} finally {
  db.close();
}
console.log(out);
