/**
 * `npm run admin:create` — the only way an account comes into existence besides
 * an admin's invite link (`D-18`, `NFR-12`), and the recovery path when nobody
 * can sign in.
 *
 * It creates the account with a random password nobody knows and prints a
 * targeted invite URL: redeeming it sets that account's password (and signs it
 * in), so no second account is ever involved. `--reset-password <handle>` mints
 * the same targeted invite for an existing account instead.
 *
 * Environment: `DATABASE_PATH` chooses the database (default `data/browntown.db`)
 * and `PUBLIC_ORIGIN` builds the URL. A `.env` or `deploy/.env` in the working
 * directory is loaded first (ambient variables win), matching compose.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { hashPassword } from "../auth/password.js";
import { inviteUrl, mintInvite } from "../auth/invites.js";
import { ConfigError, loadConfig, type AppConfig } from "../config.js";
import { openDatabase } from "../db.js";
import { AppError } from "../errors.js";
import { createUserService, normalizeHandle } from "../users/service.js";

const USAGE = `Usage:
  npm run admin:create -- --handle <handle> [--admin]
  npm run admin:create -- --reset-password <handle>

Creates the account with a random unusable password and prints a single-use
invite link (valid 7 days) that sets that account's password and signs it in.
With --reset-password, prints the same kind of link for an existing account.

Options:
  --handle <handle>         handle for the new account (3-32, [a-z0-9_])
  --admin                   make the new account an admin
  --reset-password <handle> reset this handle's password via an invite
  --env-file <path>         read variables from this file (default: .env or
                            deploy/.env in the working directory)
  -h, --help                show this text

The database comes from DATABASE_PATH and links from PUBLIC_ORIGIN.`;

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

interface CliOptions {
  handle: string | null;
  resetHandle: string | null;
  envFile: string | null;
  admin: boolean;
  help: boolean;
}

function parseArguments(argv: string[]): CliOptions {
  let handle: string | null = null;
  let resetHandle: string | null = null;
  let envFile: string | null = null;
  let admin = false;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    const equals = raw.indexOf("=");
    const flag = equals === -1 ? raw : raw.slice(0, equals);
    const inline = equals === -1 ? undefined : raw.slice(equals + 1);
    const nextValue = (): string => {
      if (inline !== undefined) {
        if (inline === "") throw new UsageError(`${flag} needs a value.`);
        return inline;
      }
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new UsageError(`${flag} needs a value.`);
      }
      index += 1;
      return value;
    };

    switch (flag) {
      case "--handle":
        handle = normalizeHandle(nextValue());
        break;
      case "--reset-password":
        resetHandle = normalizeHandle(nextValue());
        break;
      case "--env-file":
        envFile = nextValue();
        break;
      case "--admin":
        admin = true;
        break;
      case "--help":
      case "-h":
        help = true;
        break;
      default:
        throw new UsageError(`Unknown argument: ${raw}`);
    }
  }

  if (help) return { handle, resetHandle, envFile, admin, help };
  if (handle !== null && resetHandle !== null) {
    throw new UsageError("Use either --handle or --reset-password, not both.");
  }
  if (handle === null && resetHandle === null) {
    throw new UsageError("Nothing to do: pass --handle <handle> or --reset-password <handle>.");
  }
  return { handle, resetHandle, envFile, admin, help };
}

/** Ambient variables win; a missing candidate file is simply skipped. */
function loadEnvironmentFile(explicitPath: string | null): void {
  if (explicitPath !== null) {
    if (!existsSync(explicitPath)) {
      throw new UsageError(`No environment file at ${explicitPath}.`);
    }
    process.loadEnvFile(explicitPath);
    return;
  }
  for (const candidate of [".env", join("deploy", ".env")]) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
  }
}

function printInvite(config: AppConfig, label: string, expiresAt: number, url: string): void {
  console.log("browntown admin:create");
  console.log(`  database  ${config.databasePath}`);
  console.log(`  account   ${label}`);
  console.log(`  expires   ${new Date(expiresAt).toISOString()} (single use)`);
  console.log("");
  console.log(url);
}

/** Runs the command; the returned number is the process exit code. */
export async function runAdminCreate(argv: string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArguments(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`admin:create: ${error.message}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  try {
    loadEnvironmentFile(options.envFile);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`admin:create: ${error.message}`);
    return 1;
  }

  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    return 1;
  }

  const db = openDatabase({ path: config.databasePath });
  try {
    const users = createUserService(db);

    if (options.resetHandle !== null) {
      const account = users.getByHandle(options.resetHandle);
      if (account === undefined) {
        console.error(
          `admin:create: no account with handle @${options.resetHandle} in ${config.databasePath}.`,
        );
        return 1;
      }
      const invite = mintInvite(db, { createdBy: account.id, userId: account.id });
      printInvite(
        config,
        `@${account.handle} (password reset)`,
        invite.expiresAt,
        inviteUrl(config.publicOrigin, invite.code),
      );
      return 0;
    }

    const handle = options.handle ?? "";
    const existing = users.getByHandle(handle);
    if (existing !== undefined) {
      console.error(
        `admin:create: @${existing.handle} already exists (id ${existing.id}). ` +
          `Use --reset-password ${existing.handle} to issue a reset invite.`,
      );
      return 1;
    }

    // Nobody knows this password, so the account stays unusable until the
    // invite is redeemed and a real password is set (`D-18`).
    const unusablePassword = randomBytes(32).toString("base64url");
    const account = users.create({
      handle,
      passwordHash: await hashPassword(unusablePassword),
      isAdmin: options.admin,
    });
    const invite = mintInvite(db, { createdBy: account.id, userId: account.id });
    printInvite(
      config,
      `@${account.handle}${account.isAdmin ? " (admin)" : ""}`,
      invite.expiresAt,
      inviteUrl(config.publicOrigin, invite.code),
    );
    return 0;
  } catch (error) {
    if (error instanceof AppError) {
      console.error(`admin:create: ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    db.close();
  }
}
