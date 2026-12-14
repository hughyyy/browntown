/**
 * Decorators `buildApp` installs. Downstream plugins read their dependencies
 * from here (`app.db`, `app.access`, …) instead of importing a singleton.
 */
import type { Access } from "./access.js";
import type { AppConfig } from "./config.js";
import type { Db } from "./db.js";
import type { MediaStore } from "./media/storage.js";
import type { Hub } from "./realtime/hub.js";
import type { PresenceService } from "./realtime/presence.js";

declare module "fastify" {
  interface FastifyInstance {
    config: AppConfig;
    db: Db;
    access: Access;
    media: MediaStore;
    hub: Hub;
    /**
     * The derived presence service (`FR-9`). Optional because an app built
     * without the realtime plugin (CLI, narrow tests) has no live sockets.
     */
    presence?: PresenceService;
  }
}
