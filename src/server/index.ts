/**
 * Process entry point: config → database → app → listen → graceful stop.
 * Migrations run here (on container start), forward only (`D-17`).
 */
import { createAccess } from "./access.js";
import { buildApp } from "./app.js";
import { ConfigError, loadConfig, type AppConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { createMediaStore } from "./media/storage.js";
import { Hub } from "./realtime/hub.js";

function exitWith(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) exitWith(error.message);
    throw error;
  }

  const db = openDatabase({ path: config.databasePath });
  const access = createAccess(db);
  const hub = new Hub(access);
  const media = createMediaStore({ dir: config.mediaDir });
  const app = await buildApp(config, { db, media, hub, access });

  let closing = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, "shutting down");
    try {
      await app.close();
    } finally {
      db.close();
    }
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void shutdown(signal).then(() => process.exit(0));
    });
  }

  try {
    await app.listen({ port: config.port, host: "0.0.0.0" });
  } catch (error) {
    app.log.error({ err: error }, "failed to listen");
    db.close();
    process.exit(1);
  }
}

await main();
