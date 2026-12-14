/**
 * Image storage contract (`D-24`, media layout from `D-17`).
 *
 * Bytes live at `MEDIA_DIR/<yyyymm>/<uuid>.webp` (UTC month). Everything is
 * re-encoded by `sharp`, which drops EXIF/XMP/ICC metadata and applies the
 * EXIF orientation; the original upload is never stored. Inputs are accepted
 * by magic bytes only — the client's filename and Content-Type are ignored,
 * and SVG is never an image here.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, mkdirSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

/** What the caller says the image is for; it sets the stored sizes. */
export type ImageKind = "avatar" | "photo" | "gif";

export interface StoredImage {
  /** Relative storage key; never send it to a client. */
  key: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  /** Smaller variant (avatar 64 px, image/gif 320 px); never null. */
  thumbKey: string | null;
}

export interface MediaObject {
  stream: Readable;
  mime: string;
  size: number;
}

export interface MediaStore {
  putImage(buffer: Buffer, kind: ImageKind): Promise<StoredImage>;
  /** Resolves a storage key to bytes, or null when the key is wrong/absent. */
  openMedia(key: string): Promise<MediaObject | null>;
}

/** Thrown for input that is not an accepted raster image. */
export class ImageRejectedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ImageRejectedError";
  }
}

const ACCEPTED_MIME: Record<string, true> = {
  "image/jpeg": true,
  "image/png": true,
  "image/webp": true,
  "image/gif": true,
  "image/heic": true,
  "image/heif": true,
  "image/avif": true,
};

const MIME_BY_EXTENSION: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".m4a": "audio/mp4",
};

/** `202612` for 2026-12-14T…Z. Month bucketing keeps directories small. */
function monthBucket(now: Date): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}${month}`;
}

interface Encoded {
  data: Buffer;
  width: number;
  height: number;
}

async function encode(source: Buffer, kind: ImageKind, target: "main" | "thumb"): Promise<Encoded> {
  const animated = kind === "gif";
  const pipeline = sharp(source, { animated, failOn: "error" }).rotate();
  if (kind === "avatar") {
    const size = target === "main" ? 256 : 64;
    pipeline.resize(size, size, { fit: "cover", position: "centre" });
  } else {
    const max = target === "main" ? 2048 : 320;
    pipeline.resize({ width: max, height: max, fit: "inside", withoutEnlargement: true });
  }
  const { data, info } = await pipeline.webp({ quality: animated ? 80 : 84 }).toBuffer({
    resolveWithObject: true,
  });
  const height = animated ? (info.pageHeight ?? info.height) : info.height;
  return { data, width: info.width, height };
}

export function createMediaStore(options: { dir: string }): MediaStore {
  const root = resolve(options.dir);
  mkdirSync(root, { recursive: true });

  return {
    async putImage(buffer: Buffer, kind: ImageKind): Promise<StoredImage> {
      if (buffer.length === 0) throw new ImageRejectedError("empty input");
      const detected = await fileTypeFromBuffer(buffer);
      if (!detected || ACCEPTED_MIME[detected.mime] !== true) {
        throw new ImageRejectedError(
          detected ? `unsupported image type ${detected.mime}` : "not an image",
        );
      }

      const main = await encode(buffer, kind, "main");
      const thumb = await encode(main.data, kind, "thumb");

      const bucket = monthBucket(new Date());
      const stem = randomUUID();
      const key = `${bucket}/${stem}.webp`;
      const thumbKey = `${bucket}/${stem}.thumb.webp`;
      const dir = join(root, bucket);
      mkdirSync(dir, { recursive: true });
      await Promise.all([
        writeFile(join(root, key), main.data),
        writeFile(join(root, thumbKey), thumb.data),
      ]);

      return {
        key,
        mime: "image/webp",
        bytes: main.data.byteLength,
        width: main.width,
        height: main.height,
        thumbKey,
      };
    },

    async openMedia(key: string): Promise<MediaObject | null> {
      // A storage key is relative and UUID-shaped; anything that would escape
      // MEDIA_DIR is answered with "not found", never an error.
      if (key.length === 0 || key.includes("\0")) return null;
      const path = resolve(root, key);
      if (path !== root && !path.startsWith(root + sep)) return null;
      const mime = MIME_BY_EXTENSION[extname(path).toLowerCase()];
      if (!mime) return null;
      try {
        const info = await stat(path);
        if (!info.isFile()) return null;
        return { stream: createReadStream(path), mime, size: info.size };
      } catch {
        return null;
      }
    },
  };
}
