/**
 * Entry point named by `package.json` (`npm run admin:create`). Behaviour lives
 * in `admin-create.ts`; this file only wires argv to an exit code.
 */
import { runAdminCreate } from "./admin-create.js";

process.exitCode = await runAdminCreate(process.argv.slice(2));
