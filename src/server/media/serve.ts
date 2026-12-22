/**
 * `GET /media/:id` — the only way attachment bytes leave the server (`D-24`,
 * `docs/02` §7).
 *
 * Membership is checked per request, every time:
 *
 *   attachment → message → conversation_members (or "a channel is readable by
 *   every registered user", via the shared `Access` predicate)
 *
 * A missing row, an unclaimed draft, a soft-deleted message and a non-member are
 * all answered 404 — the caller learns nothing about which one it was (`D-10`,
 * `§7.7`). `?size=thumb` serves the 320 px variant `MediaStore.putImage` wrote,
 * under exactly the same authorization and headers; an attachment without one
 * (a voice note, or a missing file) is a 404 too.
 *
 * `Range` is supported because voice playback and WebKit both ask for it; the
 * cache is private and immutable because an attachment id never changes its
 * bytes.
 *
 * Avatars are AUTH's: `GET /api/users/:id/avatar`. They belong to an account,
 * not to a message, so there is no conversation to authorize against.
 */
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AttachmentKind } from "../../shared/types.js";
import { caller } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { emitEvent } from "../observability/events.js";
import { findOwnDraftPreview, findServableAttachment } from "./attachments.js";

/** The cache header every media response carries (`docs/02` §7.2). */
const MEDIA_CACHE_CONTROL = "private, max-age=31536000, immutable";

/** Kinds the browser may render in place; anything else is a download. */
const INLINE_KINDS: Record<AttachmentKind, true> = {
  image: true,
  gif: true,
  voice: true,
};

/** A parsed single range; `full` means "serve the whole file". */
type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

/**
 * Parses `Range: bytes=…`. Only a single range is honoured: a multi-range
 * request is answered with the whole file, which RFC 9110 allows. Malformed
 * headers are ignored; a syntactically valid but out-of-bounds range is 416.
 */
function parseRange(header: string | undefined, size: number): ByteRange {
  if (typeof header !== "string" || header.trim() === "") return { kind: "full" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { kind: "full" };
  const [, rawStart = "", rawEnd = ""] = match;
  if (rawStart === "" && rawEnd === "") return { kind: "full" };

  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, size - suffix);
    return { kind: "partial", start, end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
  if (rawEnd === "") return { kind: "partial", start, end: size - 1 };

  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return { kind: "full" };
  return { kind: "partial", start, end: Math.min(requestedEnd, size - 1) };
}

/** Yields `length` bytes of `source` starting at `start`, without buffering it. */
async function* sliceStream(
  source: Readable,
  start: number,
  length: number,
): AsyncGenerator<Buffer> {
  let position = 0;
  let remaining = length;
  for await (const chunk of source as AsyncIterable<Buffer>) {
    if (remaining <= 0) break;
    const chunkStart = position;
    position += chunk.byteLength;
    const begin = Math.max(0, start - chunkStart);
    if (begin >= chunk.byteLength) continue;
    const take = Math.min(chunk.byteLength - begin, remaining);
    remaining -= take;
    yield chunk.subarray(begin, begin + take);
  }
}

function mediaHeaders(reply: FastifyReply, mime: string, size: number, inline: boolean): void {
  reply.header("content-type", mime);
  reply.header("x-content-type-options", "nosniff");
  reply.header("cache-control", MEDIA_CACHE_CONTROL);
  reply.header("content-disposition", inline ? "inline" : "attachment");
  reply.header("accept-ranges", "bytes");
  reply.header("content-length", size);
}

function notFound(): AppError {
  return new AppError("not_found", "Not found", 404);
}

/** Registers the read route. Prefix is `/` (the media plugin). */
export function registerServeRoutes(app: FastifyInstance): void {
  app.get<{ Params: { id: string }; Querystring: { size?: string } }>(
    "/media/:id",
    async (request, reply) => {
      const viewer = caller(request);
      const rawId = request.params.id;
      const refuse = (reason: string, attachmentId: number | null = null): never => {
        emitEvent(
          app.log,
          "media.served_not_found",
          { userId: viewer.id, reason, attachmentId },
          "warn",
        );
        throw notFound();
      };
      if (!/^\d{1,15}$/.test(rawId)) return refuse("malformed_id");

      // `?size=thumb` selects the small variant; nothing else is a size.
      const size = request.query.size;
      if (size !== undefined && size !== "thumb") {
        throw new AppError("invalid_size", "size must be thumb", 400);
      }
      const wantsThumb = size === "thumb";

      const attachment = findServableAttachment(app.db, Number(rawId));
      if (attachment === undefined || attachment.messageDeletedAt !== null) {
        return refuse("not_found", Number(rawId));
      }
      if (!app.access.isMember(attachment.conversationId, viewer.id)) {
        return refuse("not_member", attachment.id);
      }

      // Only images and GIFs have a thumbnail; a voice note never does.
      if (wantsThumb && attachment.kind === "voice") return refuse("no_thumbnail", attachment.id);
      const storageKey = wantsThumb
        ? app.media.thumbKeyOf(attachment.storageKey)
        : attachment.storageKey;

      const object = await app.media.openMedia(storageKey);
      if (object === null) {
        if (!wantsThumb) {
          // The row exists but the original is gone: a storage fault, not a client one.
          request.log.error({ attachmentId: attachment.id }, "attachment file missing");
        }
        return refuse(wantsThumb ? "thumbnail_file_missing" : "file_missing", attachment.id);
      }

      const total = object.size;
      mediaHeaders(reply, attachment.mime, total, INLINE_KINDS[attachment.kind] === true);

      const range = parseRange(request.headers.range, total);
      if (range.kind === "unsatisfiable") {
        object.stream.destroy();
        reply.removeHeader("content-length");
        reply.header("content-range", `bytes */${total}`);
        return reply.code(416).send();
      }
      if (range.kind === "partial") {
        const length = range.end - range.start + 1;
        reply.code(206);
        reply.header("content-range", `bytes ${range.start}-${range.end}/${total}`);
        reply.header("content-length", length);
        return reply.send(Readable.from(sliceStream(object.stream, range.start, length)));
      }
      return reply.send(object.stream);
    },
  );

  // `GET /api/uploads/:id/preview` — the uploader's own unclaimed image draft
  // (`docs/09-miniapps.md` §15, `docs/12-deepfry.md` §4.2). It exists for the
  // mini-app host to materialise `ctx.launch.imageDataUrl`; every other row or
  // caller gets 404, exactly like `/media/:id` does for drafts.
  app.get<{ Params: { id: string } }>(
    "/api/uploads/:id/preview",
    async (request, reply) => {
      const viewer = caller(request);
      const rawId = request.params.id;
      if (!/^\d{1,15}$/.test(rawId)) throw notFound();
      const draft = findOwnDraftPreview(app.db, Number(rawId), viewer.id);
      if (draft === undefined) throw notFound();
      const object = await app.media.openMedia(draft.storageKey);
      if (object === null) {
        request.log.error({ attachmentId: draft.id }, "draft preview file missing");
        throw notFound();
      }
      reply
        .header("content-type", object.mime)
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-length", object.size);
      return reply.send(object.stream);
    },
  );
}
