/**
 * `POST /api/uploads` and `POST /api/uploads/gif-url` (`docs/02` §4, §6).
 *
 * One request, one file, one `attachments` row with `message_id = NULL`. The
 * client's filename, declared MIME and dimensions are ignored entirely: the
 * type comes from magic bytes, the dimensions from the encoder, and the
 * duration from `ffprobe`.
 *
 * - `kind=photo` → WebP + thumbnail (`MediaStore.putImage`, 2048/320 px).
 * - `kind=gif`   → animated WebP kept, thumbnail alongside.
 * - `kind=voice` → mono 32 kbit/s Opus in Ogg, raw upload deleted, a `pending`
 *   `transcriptions` row queued for the STT worker. The 10-minute cap is read
 *   from `ffprobe`, not from the client.
 *
 * Anything that fails after bytes were written leaves no row and no temp file.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { fileTypeFromBuffer } from "file-type";
import { z } from "zod";
import type { AttachmentKind } from "../../shared/types.js";
import { MAX_UPLOAD_BYTES } from "../app.js";
import { AppError } from "../errors.js";
import { caller } from "../auth/guard.js";
import { ImageRejectedError, type ImageKind, type StoredImage } from "./storage.js";
import { emitEvent } from "../observability/events.js";
import { attachmentUrl, insertDraftAttachment } from "./attachments.js";
import { downloadGif } from "./gif-url.js";
import { createTranscoder, TranscodeError, type Transcoder } from "./transcode.js";
import { rateLimitKey } from "./viewer.js";

/** Longest accepted voice note (`FR-19`: ten minutes). */
const MAX_VOICE_DURATION_MS = 600_000;

/** `attachments` kinds a client may ask for; the row's `kind` is the wire one. */
const UPLOAD_KINDS = ["photo", "gif", "voice"] as const;
type UploadKind = (typeof UPLOAD_KINDS)[number];
/** The kinds `MediaStore.putImage` knows how to store. */
type ImageUploadKind = Exclude<UploadKind, "voice">;

/** Raster types the encoder can decode in this build (no HEIC: see the report). */
const PHOTO_MIME: Record<string, true> = {
  "image/jpeg": true,
  "image/png": true,
  "image/webp": true,
  "image/avif": true,
};

/** GIF and WebP keep their animation (`FR-18`). */
const GIF_MIME: Record<string, true> = {
  "image/gif": true,
  "image/webp": true,
};

/**
 * Containers a browser or phone records voice into. `file-type` reports the
 * WebM/MP4 containers as `video/*` even when they hold one audio track, so the
 * container name is allowed here and the stream layout is checked by ffprobe.
 */
const AUDIO_CONTAINER_MIME: Record<string, true> = {
  "video/webm": true,
  "video/mp4": true,
  "video/ogg": true,
  "application/ogg": true,
  "application/mp4": true,
};

/** What `POST /api/uploads*` answers: the wire `Attachment` plus its id. */
export interface UploadedAttachment {
  id: number;
  kind: AttachmentKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  url: string;
}

/** `20 uploads / hour / user` (`docs/02` §8). */
const UPLOAD_RATE_LIMIT = { max: 20, timeWindow: "1 hour", keyGenerator: rateLimitKey } as const;

const gifUrlBody = z.object({
  url: z.string().trim().min(8).max(4_096),
});

function isAudioContainer(mime: string): boolean {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return base.startsWith("audio/") || AUDIO_CONTAINER_MIME[base] === true;
}

function isUploadKind(value: string): value is UploadKind {
  return (UPLOAD_KINDS as readonly string[]).includes(value);
}

function payload(
  id: number,
  kind: AttachmentKind,
  image: { mime: string; bytes: number; width?: number | null; height?: number | null },
  durationMs: number | null,
): UploadedAttachment {
  return {
    id,
    kind,
    mime: image.mime,
    bytes: image.bytes,
    width: image.width ?? null,
    height: image.height ?? null,
    durationMs,
    url: attachmentUrl(id),
  };
}

/** Maps multipart library failures onto the API's error shape. */
function toUploadError(error: unknown): Error {
  if (error instanceof AppError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "FST_REQ_FILE_TOO_LARGE") {
    return new AppError("payload_too_large", "Files are limited to 25 MB", 413);
  }
  if (typeof code === "string" && code.startsWith("FST_")) {
    return new AppError("invalid_upload", "Send one file and a kind field", 400);
  }
  return error instanceof Error ? error : new Error(String(error));
}

/** Maps a probe/transcode failure onto the status the client can act on. */
function toVoiceError(app: FastifyInstance, error: TranscodeError): AppError {
  if (error.kind === "unavailable") {
    app.log.error({ err: error }, "ffmpeg/ffprobe unavailable; voice uploads refused");
    return new AppError("transcoder_unavailable", "Voice notes cannot be processed right now", 503);
  }
  if (error.kind === "timeout") {
    app.log.warn({ err: error }, "voice transcode timed out");
    return new AppError("voice_transcode_timeout", "That audio took too long to process", 504);
  }
  app.log.warn({ err: error }, "voice transcode failed");
  return new AppError("unsupported_media_type", "That audio could not be decoded", 415);
}

interface MultipartUpload {
  kind: string | null;
  buffer: Buffer;
}

/** Reads exactly one file part plus the `kind` field, with the 25 MB cap. */
async function readMultipart(request: FastifyRequest): Promise<MultipartUpload> {
  let kindField: string | null = null;
  let buffer: Buffer | null = null;
  let overflow = false;

  try {
    const parts = request.parts({
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 8, parts: 8 },
    });
    for await (const part of parts) {
      if (part.type === "field") {
        if (part.fieldname === "kind" && typeof part.value === "string") {
          kindField = part.value;
        }
        continue;
      }
      if (buffer !== null) {
        // Drain the part so the request is not left half-read, then refuse.
        await part.toBuffer();
        throw new AppError("invalid_upload", "One file per upload", 400);
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of part.file as AsyncIterable<Buffer>) {
        total += chunk.byteLength;
        if (total <= MAX_UPLOAD_BYTES) chunks.push(chunk);
      }
      if (part.file.truncated === true || total > MAX_UPLOAD_BYTES) overflow = true;
      buffer = Buffer.concat(chunks, Math.min(total, MAX_UPLOAD_BYTES));
    }
  } catch (error) {
    throw toUploadError(error);
  }

  if (overflow) throw new AppError("payload_too_large", "Files are limited to 25 MB", 413);
  if (buffer === null) throw new AppError("invalid_upload", "One file is required", 400);
  return { kind: kindField, buffer };
}

export interface UploadRouteOptions {
  /** Shared ffmpeg/ffprobe wrapper; one instance per process. */
  transcoder?: Transcoder;
}

/**
 * Registers both upload routes. Prefix is `/` (the media plugin), so the paths
 * below are absolute.
 */
export function registerUploadRoutes(
  app: FastifyInstance,
  options: UploadRouteOptions = {},
): void {
  const transcoder = options.transcoder ?? createTranscoder();

  const encodeImage = async (buffer: Buffer, kind: ImageKind): Promise<StoredImage> => {
    try {
      return await app.media.putImage(buffer, kind);
    } catch (error) {
      if (error instanceof ImageRejectedError) {
        throw new AppError("unsupported_media_type", "That image could not be decoded", 415);
      }
      app.log.warn({ err: error }, "image encode failed");
      throw new AppError("unsupported_media_type", "That image could not be decoded", 415);
    }
  };

  /** Sniff, encode, insert; shared by the multipart and the URL uploads. */
  const storeImage = async (
    viewerId: number,
    buffer: Buffer,
    kind: ImageUploadKind,
    detectedMime: string | undefined,
  ): Promise<UploadedAttachment> => {
    const allowed = kind === "photo" ? PHOTO_MIME : GIF_MIME;
    if (detectedMime === undefined || allowed[detectedMime] !== true) {
      throw new AppError(
        "unsupported_media_type",
        kind === "photo"
          ? "Photos must be JPEG, PNG, WebP or AVIF"
          : "GIFs must be GIF or WebP",
        415,
      );
    }
    const stored = await encodeImage(buffer, kind);
    const attachmentKind: AttachmentKind = kind === "photo" ? "image" : "gif";
    const id = insertDraftAttachment(app.db, {
      uploadedBy: viewerId,
      kind: attachmentKind,
      storageKey: stored.key,
      mime: stored.mime,
      bytes: stored.bytes,
      width: stored.width,
      height: stored.height,
    });
    return payload(id, attachmentKind, stored, null);
  };

  const storeVoice = async (
    viewerId: number,
    buffer: Buffer,
    detectedMime: string | undefined,
  ): Promise<UploadedAttachment> => {
    if (detectedMime === undefined || !isAudioContainer(detectedMime)) {
      throw new AppError("unsupported_media_type", "That file is not an audio recording", 415);
    }

    const tmpDir = resolve(app.config.mediaDir, "..", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const stem = randomUUID();
    const inputPath = join(tmpDir, `${stem}.upload`);
    const outputPath = join(tmpDir, `${stem}.ogg`);

    try {
      await writeFile(inputPath, buffer);

      let durationMs: number;
      try {
        const facts = await transcoder.probe(inputPath);
        if (!facts.hasAudio) {
          throw new AppError("unsupported_media_type", "That recording has no audio track", 415);
        }
        if (facts.durationMs <= 0) {
          throw new AppError("unsupported_media_type", "That recording has no duration", 415);
        }
        durationMs = facts.durationMs;
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (error instanceof TranscodeError) throw toVoiceError(app, error);
        throw error;
      }

      if (durationMs > MAX_VOICE_DURATION_MS) {
        throw new AppError("voice_too_long", "Voice notes are limited to 10 minutes", 413);
      }

      try {
        await transcoder.toOpusVoice(inputPath, outputPath);
      } catch (error) {
        if (error instanceof TranscodeError) throw toVoiceError(app, error);
        throw error;
      }

      const ogg = await readFile(outputPath);
      if (ogg.byteLength === 0) {
        throw new AppError("unsupported_media_type", "The recording produced no audio", 415);
      }

      const stored = await app.media.putFile(ogg, "ogg", "audio/ogg");
      const id = insertDraftAttachment(app.db, {
        uploadedBy: viewerId,
        kind: "voice",
        storageKey: stored.key,
        mime: stored.mime,
        bytes: stored.bytes,
        durationMs,
      });
      app.db.run(
        `INSERT INTO transcriptions (attachment_id, status, attempts) VALUES (?, 'pending', 0)`,
        id,
      );
      return payload(id, "voice", stored, durationMs);
    } finally {
      // The raw upload never outlives the request, on every path.
      await Promise.all([
        rm(inputPath, { force: true }),
        rm(outputPath, { force: true }),
      ]).catch(() => undefined);
    }
  };

  app.post(
    "/api/uploads",
    { config: { rateLimit: UPLOAD_RATE_LIMIT } },
    async (request, reply) => {
      const viewer = caller(request);
      let kind: string | null = null;
      try {
        const upload = await readMultipart(request);
        kind = upload.kind;
        if (upload.buffer.byteLength === 0) {
          throw new AppError("invalid_upload", "The file is empty", 400);
        }
        if (kind === null || !isUploadKind(kind)) {
          throw new AppError("invalid_kind", "kind must be photo, gif or voice", 400);
        }

        const detected = await fileTypeFromBuffer(upload.buffer);
        const attachment =
          kind === "voice"
            ? await storeVoice(viewer.id, upload.buffer, detected?.mime)
            : await storeImage(viewer.id, upload.buffer, kind, detected?.mime);

        emitEvent(app.log, "media.upload", {
          userId: viewer.id,
          kind: attachment.kind,
          bytes: attachment.bytes,
          mime: attachment.mime,
          durationMs: attachment.durationMs,
        });
        reply.code(201);
        return attachment;
      } catch (error) {
        emitEvent(
          app.log,
          "media.rejected",
          {
            userId: viewer.id,
            kind: kind ?? "unknown",
            reason: error instanceof AppError ? error.code : "internal",
          },
          "warn",
        );
        throw error;
      }
    },
  );

  app.post(
    "/api/uploads/gif-url",
    { config: { rateLimit: UPLOAD_RATE_LIMIT } },
    async (request, reply) => {
      const viewer = caller(request);
      try {
        const { url } = gifUrlBody.parse(request.body ?? {});
        const downloaded = await downloadGif(url);
        const attachment = await storeImage(
          viewer.id,
          downloaded.buffer,
          "gif",
          downloaded.mime,
        );
        emitEvent(app.log, "media.upload", {
          userId: viewer.id,
          kind: attachment.kind,
          bytes: attachment.bytes,
          mime: attachment.mime,
          durationMs: attachment.durationMs,
        });
        reply.code(201);
        return attachment;
      } catch (error) {
        emitEvent(
          app.log,
          "media.rejected",
          {
            userId: viewer.id,
            kind: "gif",
            reason: error instanceof AppError ? error.code : "internal",
          },
          "warn",
        );
        throw error;
      }
    },
  );
}
