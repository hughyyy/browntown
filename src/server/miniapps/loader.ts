/**
 * Built-in mini-app loader (`docs/09-miniapps.md` §14.6).
 *
 * Scans `<repo>/miniapps/<id>/manifest.json` (or `MINIAPPS_DIR`) on startup and
 * upserts each valid app as `builtin=1, enabled=1`. A broken manifest is logged
 * as an error-level `miniapp.installed` event and skipped without stopping the
 * server.
 */
import type { Db } from "../db.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import { listBuiltinDirs, readBuiltinManifest, resolveBuiltinDir } from "./store.js";

export interface LoadBuiltinsOptions {
  dir?: string;
  now?: number;
  logger?: EventLogger;
}

export interface LoadBuiltinsResult {
  loaded: number;
  skipped: number;
}

export function loadBuiltins(
  db: Db,
  options: LoadBuiltinsOptions = {},
): LoadBuiltinsResult {
  const now = options.now ?? Date.now();
  const dir = options.dir ?? resolveBuiltinDir();
  let loaded = 0;
  let skipped = 0;

  for (const entry of listBuiltinDirs(dir)) {
    try {
      const manifest = readBuiltinManifest(entry.manifestPath);
      if (manifest.id !== entry.id) {
        throw new Error(`manifest id "${manifest.id}" does not match directory "${entry.id}"`);
      }
      const existing = db.get<{ id: string }>(
        `SELECT id FROM miniapps WHERE id = ?`,
        manifest.id,
      );
      db.run(
        `INSERT INTO miniapps
           (id, name, version, description, entry, icon, manifest_json, max_stake, max_payout,
            enabled, builtin, storage_bytes, installed_by, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, NULL, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           version = excluded.version,
           description = excluded.description,
           entry = excluded.entry,
           icon = excluded.icon,
           manifest_json = excluded.manifest_json,
           max_stake = excluded.max_stake,
           max_payout = excluded.max_payout,
           enabled = 1,
           builtin = 1,
           updated_at = excluded.updated_at`,
        manifest.id,
        manifest.name,
        manifest.version,
        manifest.description ?? null,
        manifest.entry,
        manifest.icon ?? null,
        JSON.stringify(manifest),
        manifest.maxStake,
        manifest.maxPayout,
        now,
        now,
      );
      if (existing === undefined) {
        emitEvent(options.logger, "miniapp.installed", {
          appId: manifest.id,
          version: manifest.version,
          builtin: true,
        });
      } else {
        emitEvent(options.logger, "miniapp.updated", {
          appId: manifest.id,
          version: manifest.version,
          builtin: true,
        });
      }
      loaded += 1;
    } catch (error) {
      skipped += 1;
      const message = error instanceof Error ? error.message : String(error);
      emitEvent(
        options.logger,
        "miniapp.installed",
        { appId: entry.id, error: message.slice(0, 200), builtin: true },
        "error",
      );
    }
  }

  return { loaded, skipped };
}
