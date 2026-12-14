/**
 * Decorators `buildApp` installs. Downstream plugins read their dependencies
 * from here (`app.db`, `app.access`, …) instead of importing a singleton.
 */
import type { Access } from "./access.js";
import type { AppConfig } from "./config.js";
import type { Db } from "./db.js";
import type { MediaStore } from "./media/storage.js";
import type { Hub } from "./realtime/hub.js";

declare module "fastify" {
  interface FastifyInstance {
    config: AppConfig;
    db: Db;
    access: Access;
    media: MediaStore;
    hub: Hub;
  }
}
