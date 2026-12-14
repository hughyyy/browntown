/**
 * Fixtures for the media stream: a migrated temp database, the real `buildApp`,
 * seeded users and sessions, and multipart/GIF helpers.
 *
 * Sessions are inserted directly (`sessions.token_hash` = SHA-256 of the token)
 * because AUTH's login route is a different stream; the media routes only ever
 * see the cookie, which is exactly what these fixtures produce.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import sharp from "sharp";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig, type AppConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import { Hub } from "../../src/server/realtime/hub.js";

export interface TestUser {
  id: number;
  handle: string;
  /** The raw cookie token; also what `bt_session` carries. */
  token: string;
}

export interface Harness {
  app: FastifyInstance;
  db: Db;
  dir: string;
  mediaDir: string;
  config: AppConfig;
  user(handle: string): TestUser;
  conversation(kind: "dm" | "group" | "channel", memberIds: number[], name?: string): number;
  message(conversationId: number, authorId: number, body?: string): number;
  claim(attachmentId: number, messageId: number): void;
  upload(user: TestUser, input: UploadInput): Promise<LightMyRequestResponse>;
  inject(
    user: TestUser | null,
    options: {
      method: "GET" | "POST" | "PATCH" | "DELETE";
      url: string;
      payload?: string | Record<string, unknown> | Buffer;
      headers?: Record<string, string>;
    },
  ): Promise<LightMyRequestResponse>;
  close(): Promise<void>;
}

export interface UploadInput {
  kind: string;
  data: Buffer;
  filename?: string;
  contentType?: string;
  /** Send the file part before the `kind` field. */
  fileFirst?: boolean;
}

/** `Cookie` header for a fixture user. */
export function auth(user: TestUser | null): Record<string, string> {
  return user === null ? {} : { cookie: `bt_session=${user.token}` };
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** A solid-colour PNG, the stand-in for every "real photo" in these tests. */
export function png(width = 800, height = 600): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: "#3366cc" },
  })
    .png()
    .toBuffer();
}

/** A one-frame GIF: the smallest thing `file-type` calls `image/gif`. */
export const TINY_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

/** `seconds` of audio in a browser-recordable WebM/Opus container. */
export function webmAudio(dir: string, seconds: number): Buffer {
  const path = join(dir, `fixture-${randomUUID()}.webm`);
  const source =
    seconds <= 5
      ? `sine=frequency=440:sample_rate=48000:duration=${seconds}`
      : "anullsrc=r=48000:cl=mono";
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    source,
    "-t",
    String(seconds),
    "-ac",
    "1",
    "-c:a",
    "libopus",
    "-b:a",
    seconds > 60 ? "8k" : "32k",
    path,
  ]);
  return readFileSync(path);
}

/**
 * A streamed WebM (`-f webm -live 1`): no container duration, no stream
 * duration — exactly what `MediaRecorder` hands the server. The fixture checks
 * itself, so a test that relies on the packet fallback cannot silently pass
 * against a normal WebM.
 */
export function durationlessWebmAudio(dir: string, seconds: number): Buffer {
  const path = join(dir, `fixture-live-${randomUUID()}.webm`);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-ac",
    "1",
    "-c:a",
    "libopus",
    "-b:a",
    "32k",
    "-f",
    "webm",
    "-live",
    "1",
    path,
  ]);
  const parsed = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "json",
      path,
    ]).toString("utf8"),
  ) as { format?: { duration?: unknown } };
  if (parsed.format?.duration !== undefined) {
    throw new Error(
      `fixture is not durationless: container reports ${String(parsed.format.duration)}`,
    );
  }
  return readFileSync(path);
}

/** Builds a one-file multipart body; `kind` is a field, never a filename. */
export function multipartBody(input: UploadInput): { body: Buffer; contentType: string } {
  const boundary = `----browntown${randomUUID().replace(/-/g, "")}`;
  const field = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${input.kind}\r\n`,
  );
  const file = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.filename ?? "upload.bin"}"\r\n` +
        `Content-Type: ${input.contentType ?? "application/octet-stream"}\r\n\r\n`,
    ),
    input.data,
    Buffer.from("\r\n"),
  ]);
  const closing = Buffer.from(`--${boundary}--\r\n`);
  const body = Buffer.concat(input.fileFirst ? [file, field, closing] : [field, file, closing]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function createHarness(
  env: Record<string, string> = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-media-test-"));
  const mediaDir = join(dir, "media");
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_PATH: join(dir, "browntown.db"),
    MEDIA_DIR: mediaDir,
    ...env,
  });

  const db = openDatabase({ path: config.databasePath });
  const access = createAccess(db);
  const hub = new Hub(access);
  const media = createMediaStore({ dir: config.mediaDir });
  const app = await buildApp(config, { db, access, media, hub });

  const now = Date.now();

  const harness: Harness = {
    app,
    db,
    dir,
    mediaDir,
    config,

    user(handle: string): TestUser {
      const id = Number(
        db.run(
          `INSERT INTO users (handle, display_name, password_hash, created_at)
           VALUES (?, ?, ?, ?)`,
          handle,
          handle,
          "not-a-real-hash",
          now,
        ).lastInsertRowid,
      );
      const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
      db.run(
        `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
        id,
        sha256(token),
        now,
        now,
        now + 24 * 60 * 60 * 1000,
      );
      return { id, handle, token };
    },

    conversation(kind, memberIds, name) {
      const first = memberIds[0];
      if (first === undefined) throw new Error("a conversation needs a member");
      const dmKey =
        kind === "dm" && memberIds.length === 2
          ? `${Math.min(...memberIds)}:${Math.max(...memberIds)}`
          : null;
      const id = Number(
        db.run(
          `INSERT INTO conversations (kind, name, dm_key, created_by, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          kind,
          name ?? null,
          dmKey,
          first,
          now,
        ).lastInsertRowid,
      );
      for (const userId of memberIds) {
        db.run(
          `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
           VALUES (?, ?, ?, ?)`,
          id,
          userId,
          userId === first ? "owner" : "member",
          now,
        );
      }
      return id;
    },

    message(conversationId, authorId, body = "") {
      return Number(
        db.run(
          `INSERT INTO messages (conversation_id, author_id, body, created_at)
           VALUES (?, ?, ?, ?)`,
          conversationId,
          authorId,
          body,
          now,
        ).lastInsertRowid,
      );
    },

    claim(attachmentId, messageId) {
      db.run(`UPDATE attachments SET message_id = ? WHERE id = ?`, messageId, attachmentId);
    },

    async upload(user, input) {
      const { body, contentType } = multipartBody(input);
      return harness.inject(user, {
        method: "POST",
        url: "/api/uploads",
        headers: { "content-type": contentType },
        payload: body,
      });
    },

    async inject(user, options) {
      return app.inject({
        method: options.method,
        url: options.url,
        headers: { ...auth(user), ...options.headers },
        payload: options.payload,
      });
    },

    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };

  return harness;
}
