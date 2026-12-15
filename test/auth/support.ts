/**
 * Shared fixtures for the AUTH tests: a throwaway database, media root and app
 * per test, built exactly the way `src/server/index.ts` builds them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { hashPassword } from "../../src/server/auth/password.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import { Hub } from "../../src/server/realtime/hub.js";
import {
  createUserService,
  type Account,
  type UserService,
} from "../../src/server/users/service.js";

export const TEST_ORIGIN = "https://chat.browntown.test";
export const TEST_PASSWORD = "correct horse battery";
export const TEST_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** A stored hash that never matches anything, for accounts a test never logs in as. */
const UNUSABLE_HASH = "$argon2id$v=19$m=19456,t=2,p=1$unusable$unusable";

export interface AuthFixture {
  app: FastifyInstance;
  db: Db;
  users: UserService;
  /** The temporary root holding `browntown.db` and `media/`. */
  dir: string;
}

export async function createFixture(
  t: TestContext,
  /** Extra environment, e.g. `{ TOKEN_ENC_KEY: "…" }`. */
  env: Record<string, string> = {},
): Promise<AuthFixture> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-auth-"));
  const mediaDir = join(dir, "media");
  // `app.config.mediaDir` must be the directory the store writes to: avatar
  // replacement deletes the old file through the config value.
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_ORIGIN: TEST_ORIGIN,
    DATABASE_PATH: join(dir, "browntown.db"),
    MEDIA_DIR: mediaDir,
    ...env,
  });
  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const app = await buildApp(config, {
    db,
    access,
    media: createMediaStore({ dir: mediaDir }),
    hub: new Hub(access),
  });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, users: createUserService(db), dir };
}

export interface CreateAccountOptions {
  handle: string;
  displayName?: string;
  isAdmin?: boolean;
  password?: string;
}

export async function createAccount(
  fixture: AuthFixture,
  options: CreateAccountOptions,
): Promise<Account> {
  const passwordHash = await hashPassword(options.password ?? TEST_PASSWORD);
  return fixture.users.create({
    handle: options.handle,
    displayName: options.displayName,
    isAdmin: options.isAdmin,
    passwordHash,
  });
}

/** The account `admin:create` makes: a real row whose password nobody knows. */
export function createPendingAccount(fixture: AuthFixture, handle: string): Account {
  return fixture.users.create({ handle, passwordHash: UNUSABLE_HASH });
}

/** For directory fixtures: a real hash per account would only slow the suite. */
export function createDirectoryUser(
  fixture: AuthFixture,
  handle: string,
  displayName: string,
): Account {
  return fixture.users.create({ handle, displayName, passwordHash: UNUSABLE_HASH });
}

export async function login(
  fixture: AuthFixture,
  handle: string,
  password: string,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { "user-agent": TEST_USER_AGENT, ...headers },
    payload: { handle, password },
  });
}

/** The `bt_session=…` pair from a response, for reuse as a `cookie` header. */
export function sessionCookie(response: LightMyRequestResponse): string | null {
  const header = response.headers["set-cookie"];
  const values = Array.isArray(header) ? header : header === undefined ? [] : [header];
  const match = values.find((value) => value.startsWith("bt_session="));
  if (match === undefined) return null;
  const pair = match.split(";")[0];
  return pair === "" ? null : pair;
}

export function sessionSetCookie(response: LightMyRequestResponse): string {
  const header = response.headers["set-cookie"];
  const values = Array.isArray(header) ? header : header === undefined ? [] : [header];
  return values.find((value) => value.startsWith("bt_session=")) ?? "";
}

export async function loginAs(
  fixture: AuthFixture,
  handle: string,
  password: string = TEST_PASSWORD,
): Promise<string> {
  const response = await login(fixture, handle, password);
  const cookie = sessionCookie(response);
  if (response.statusCode !== 200 || cookie === null) {
    throw new Error(`login as @${handle} failed: ${response.statusCode} ${response.body}`);
  }
  return cookie;
}
