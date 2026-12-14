/**
 * SQLite access for BrownTown.
 *
 * One writer, WAL, `synchronous = FULL` — a send is acknowledged only after the
 * write is fsynced (`NFR-6`). Migrations are forward-only and tracked by
 * `PRAGMA user_version`; every pending migration runs in one transaction, so an
 * interrupted start leaves the database at the previous version.
 */
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Values `better-sqlite3` binds without extra conversion. */
export type SqlValue = string | number | bigint | Buffer | null;

export type RawDatabase = Database.Database;

/** The handle every server module uses instead of the raw driver. */
export interface Db {
  /** Escape hatch for migrations and pragmas; prefer get/all/run. */
  readonly raw: RawDatabase;
  get<T>(sql: string, ...params: SqlValue[]): T | undefined;
  all<T>(sql: string, ...params: SqlValue[]): T[];
  run(sql: string, ...params: SqlValue[]): Database.RunResult;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface OpenDatabaseOptions {
  /** File path, or `:memory:` for tests. */
  path: string;
  /** Defaults to `<repo>/db/migrations`, which resolves the same from src and dist. */
  migrationsDir?: string;
}

/** Resolves to `<repo>/db/migrations` from either `src/server` or `dist/server`. */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../db/migrations", import.meta.url),
);

const MIGRATION_FILE = /^(\d+)_.*\.sql$/;

interface Migration {
  version: number;
  file: string;
}

function listMigrations(dir: string): Migration[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (error) {
    throw new Error(`Cannot read migrations directory ${dir}: ${(error as Error).message}`);
  }
  const migrations = files.flatMap((file) => {
    const match = MIGRATION_FILE.exec(file);
    return match ? [{ version: Number(match[1]), file }] : [];
  });
  migrations.sort((a, b) => a.version - b.version);
  return migrations;
}

function migrate(raw: RawDatabase, migrationsDir: string): void {
  const applied = Number(raw.pragma("user_version", { simple: true }));
  const migrations = listMigrations(migrationsDir);
  const newest = migrations.at(-1);
  if (applied > (newest?.version ?? 0)) {
    throw new Error(
      `Database is at migration ${applied}, but ${migrationsDir} only goes to ${newest?.version ?? 0}`,
    );
  }
  const pending = migrations.filter((migration) => migration.version > applied);
  if (pending.length === 0) return;
  raw.transaction(() => {
    for (const migration of pending) {
      raw.exec(readFileSync(join(migrationsDir, migration.file), "utf8"));
      raw.pragma(`user_version = ${migration.version}`);
    }
  })();
}

/** Opens (creating if needed), configures and migrates a database. */
export function openDatabase(options: OpenDatabaseOptions): Db {
  const { path } = options;
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });

  const raw = new Database(path);
  raw.pragma("journal_mode = WAL");
  raw.pragma("synchronous = FULL");
  raw.pragma("foreign_keys = ON");
  raw.pragma("busy_timeout = 5000");
  migrate(raw, migrationsDir);

  return {
    raw,
    get<T>(sql: string, ...params: SqlValue[]): T | undefined {
      return raw.prepare(sql).get(...params) as T | undefined;
    },
    all<T>(sql: string, ...params: SqlValue[]): T[] {
      return raw.prepare(sql).all(...params) as T[];
    },
    run(sql: string, ...params: SqlValue[]): Database.RunResult {
      return raw.prepare(sql).run(...params);
    },
    transaction<T>(fn: () => T): T {
      return raw.transaction(fn)();
    },
    close(): void {
      if (raw.open) raw.close();
    },
  };
}
