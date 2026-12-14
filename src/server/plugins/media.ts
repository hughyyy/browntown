/**
 * Owner: MEDIA — `src/server/media/**` except `storage.ts` (a W0 contract).
 *
 * Implements: FR-17 (images), FR-19 / FR-20 (voice notes), FR-21 (queueing and
 * retry), FR-24 (deleted-message media is unreachable), FR-38, NFR-9.
 * Registered with prefix `/`; declare routes here:
 *   POST /api/uploads
 *   GET  /media/:id            (membership-checked, Range, private cache)
 *   POST /api/attachments/:id/transcription/retry
 *
 * Uploads use the `25 MB` multipart limit already configured in `app.ts`; bytes
 * go through `app.media.putImage` and `app.db`. No media logic exists yet: this
 * file registers nothing on purpose.
 */
import type { FastifyPluginAsync } from "fastify";

const mediaPlugin: FastifyPluginAsync = async (_app) => {
  // MEDIA: register upload and media routes here.
};

export default mediaPlugin;
