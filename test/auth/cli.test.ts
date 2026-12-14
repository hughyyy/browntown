/**
 * `admin:create` end to end (`D-18`, `NFR-12`): the account it makes, the URL it
 * prints, and the fact that redeeming that URL signs that same account in —
 * never a second one.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FastifyInstance } from "fastify";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { runAdminCreate } from "../../src/server/cli/admin-create.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import { Hub } from "../../src/server/realtime/hub.js";
import { TEST_ORIGIN, TEST_PASSWORD } from "./support.js";

const NEW_PASSWORD = "a brand new passphrase";
const ENV_KEYS = ["DATABASE_PATH", "MEDIA_DIR", "PUBLIC_ORIGIN", "NODE_ENV"] as const;

interface CliRun {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

/** Runs the command with its console captured; restores the globals afterwards. */
async function runCli(args: string[]): Promise<CliRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...parts: unknown[]) => void stdout.push(parts.join(" "));
  console.error = (...parts: unknown[]) => void stderr.push(parts.join(" "));
  try {
    const exitCode = await runAdminCreate(args);
    return { exitCode, stdout, stderr };
  } finally {
    console.log = log;
    console.error = error;
  }
}

interface CliWorkspace {
  dir: string;
  /** Points the CLI at a temp database, then restores cwd and env. */
  restore(): void;
}

/** The CLI reads the process environment, so each test gets its own. */
function cliWorkspace(): CliWorkspace {
  const dir = mkdtempSync(join(tmpdir(), "browntown-cli-"));
  const cwd = process.cwd();
  const saved = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.chdir(dir);
  process.env.DATABASE_PATH = join(dir, "browntown.db");
  process.env.MEDIA_DIR = join(dir, "media");
  process.env.PUBLIC_ORIGIN = TEST_ORIGIN;
  delete process.env.NODE_ENV;

  return {
    dir,
    restore(): void {
      process.chdir(cwd);
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function openApp(t: TestContext, dir: string): Promise<{ app: FastifyInstance; db: Db }> {
  const databasePath = join(dir, "browntown.db");
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_ORIGIN: TEST_ORIGIN,
    DATABASE_PATH: databasePath,
    MEDIA_DIR: join(dir, "media"),
  });
  const db = openDatabase({ path: databasePath });
  const access = createAccess(db);
  const app = await buildApp(config, {
    db,
    access,
    media: createMediaStore({ dir: join(dir, "media") }),
    hub: new Hub(access),
  });
  t.after(async () => {
    await app.close();
    db.close();
  });
  return { app, db };
}

function inviteUrlOf(run: CliRun): string {
  const url = run.stdout.at(-1) ?? "";
  assert.match(url, new RegExp(`^${TEST_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/invite/`));
  return url;
}

test("the printed URL signs in the admin it created, with no second account", async (t) => {
  const workspace = cliWorkspace();
  t.after(() => workspace.restore());

  const created = await runCli(["--handle", "ada", "--admin"]);
  assert.equal(created.exitCode, 0, created.stderr.join("\n"));
  const code = inviteUrlOf(created).split("/invite/")[1];

  const { app, db } = await openApp(t, workspace.dir);
  const accepted = await app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    // A supplied handle must be ignored: the invite names the account.
    payload: { handle: "someone_else", password: NEW_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.handle, "ada");
  assert.equal(accepted.json().user.isAdmin, true);
  assert.equal(db.all(`SELECT id FROM users`).length, 1);

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { handle: "ada", password: NEW_PASSWORD },
  });
  assert.equal(login.statusCode, 200);
  assert.equal(login.json().user.handle, "ada");

  const reuse = await app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(reuse.statusCode, 400);
  assert.equal(reuse.json().error.code, "invalid_invite");
});

test("--reset-password prints a targeted URL and a duplicate handle exits non-zero", async (t) => {
  const workspace = cliWorkspace();
  t.after(() => workspace.restore());

  const created = await runCli(["--handle", "grace"]);
  assert.equal(created.exitCode, 0, created.stderr.join("\n"));
  const createCode = inviteUrlOf(created).split("/invite/")[1];

  const { app, db } = await openApp(t, workspace.dir);
  const firstAccept = await app.inject({
    method: "POST",
    url: `/api/invites/${createCode}/accept`,
    payload: { password: TEST_PASSWORD },
  });
  assert.equal(firstAccept.statusCode, 200);

  const duplicate = await runCli(["--handle", "grace"]);
  assert.equal(duplicate.exitCode, 1);
  assert.match(duplicate.stderr.join("\n"), /already exists/);
  assert.match(duplicate.stderr.join("\n"), /--reset-password grace/);

  const missing = await runCli(["--reset-password", "nobody"]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr.join("\n"), /no account with handle @nobody/);

  const reset = await runCli(["--reset-password", "grace"]);
  assert.equal(reset.exitCode, 0, reset.stderr.join("\n"));
  const resetCode = inviteUrlOf(reset).split("/invite/")[1];

  const accepted = await app.inject({
    method: "POST",
    url: `/api/invites/${resetCode}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.handle, "grace");
  assert.equal(db.all(`SELECT id FROM users`).length, 1);

  const oldPassword = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { handle: "grace", password: TEST_PASSWORD },
  });
  assert.equal(oldPassword.statusCode, 401);
  const newPassword = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { handle: "grace", password: NEW_PASSWORD },
  });
  assert.equal(newPassword.statusCode, 200);
});
