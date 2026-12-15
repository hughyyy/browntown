/**
 * Environment validation. Every value the process reads from the environment
 * lives here; nothing else calls `process.env` at runtime (the CLI and scripts
 * may). Unknown keys are ignored so the host's `.env` can carry extras.
 */
import { z } from "zod";
import pkg from "../../package.json" with { type: "json" };

export const LOG_LEVELS = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export const NODE_ENVS = ["development", "test", "production"] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];

/** `KEY=` in a `.env` file means "unset", not an empty string. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }, schema.optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(NODE_ENVS).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_PATH: z.string().min(1).default("data/browntown.db"),
    MEDIA_DIR: z.string().min(1).default("data/media"),
    SESSION_SECRET: optional(z.string().min(32, "must be at least 32 characters")),
    PUBLIC_ORIGIN: optional(z.url("must be an absolute URL, e.g. https://chat.example.com")),
    LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
    KLIPY_API_KEY: optional(z.string().min(1)),
    // Provider tokens are stored encrypted (`D-50`). Optional because nothing
    // needs writing them to run the app; a write without it answers 503.
    TOKEN_ENC_KEY: optional(
      z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex characters (32 bytes)"),
    ),
    GIT_SHA: optional(z.string().min(1)),
    // Aggregate daily agent spend cap in micro-dollars (`D-47`); runs are
    // refused once the UTC day's sum reaches it.
    AGENT_DAILY_BUDGET_MICROS: z.coerce.number().int().nonnegative().default(5_000_000),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.SESSION_SECRET) {
      ctx.addIssue({
        code: "custom",
        path: ["SESSION_SECRET"],
        message: "is required in production",
      });
    }
  });

export type AppConfig = {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  /** True when the server may serve `dist/client` (production only). */
  serveClient: boolean;
  port: number;
  databasePath: string;
  mediaDir: string;
  /** Cookie signing secret; null outside production. */
  sessionSecret: string | null;
  publicOrigin: string;
  logLevel: LogLevel;
  klipyApiKey: string | null;
  /** AES-256 key for `providers/crypto.ts`; null until the operator sets it. */
  tokenEncKey: string | null;
  /** Daily agent-spend cap in micro-dollars (`D-47`, default 5 USD). */
  agentDailyBudgetMicros: number;
  /** `GIT_SHA` (12 chars) when set, otherwise the package version. */
  version: string;
};

/** Raised by `loadConfig`; the entry point prints it and exits non-zero. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => {
      const key = issue.path.join(".") || "(env)";
      return `  - ${key}: ${issue.message}`;
    });
    throw new ConfigError(`Invalid environment:\n${lines.join("\n")}`);
  }
  const parsedEnv = parsed.data;
  const port = parsedEnv.PORT;
  const version = parsedEnv.GIT_SHA ? parsedEnv.GIT_SHA.slice(0, 12) : pkg.version;
  return {
    nodeEnv: parsedEnv.NODE_ENV,
    isProduction: parsedEnv.NODE_ENV === "production",
    serveClient: parsedEnv.NODE_ENV === "production",
    port,
    databasePath: parsedEnv.DATABASE_PATH,
    mediaDir: parsedEnv.MEDIA_DIR,
    sessionSecret: parsedEnv.SESSION_SECRET ?? null,
    publicOrigin: parsedEnv.PUBLIC_ORIGIN ?? `http://localhost:${port}`,
    logLevel: parsedEnv.LOG_LEVEL,
    klipyApiKey: parsedEnv.KLIPY_API_KEY ?? null,
    tokenEncKey: parsedEnv.TOKEN_ENC_KEY ?? null,
    agentDailyBudgetMicros: parsedEnv.AGENT_DAILY_BUDGET_MICROS,
    version,
  };
}
