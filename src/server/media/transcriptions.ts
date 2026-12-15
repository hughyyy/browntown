/**
 * `POST /api/attachments/:id/transcription/retry` (`FR-21`, `FR-38`).
 *
 * The STT worker owns the queue: it claims `status='pending'` rows and writes
 * `done`/`failed`. This route only resets a *failed* job to `pending` with its
 * attempt counter cleared, and only for a member of the conversation the voice
 * note lives in — the same 404-not-403 rule every media read follows.
 */
import type { FastifyInstance } from "fastify";
import { caller } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { emitEvent } from "../observability/events.js";

/** What a successful retry answers. */
export interface TranscriptionRetryResult {
  attachmentId: number;
  status: "pending";
  attempts: 0;
}

export function registerTranscriptionRoutes(app: FastifyInstance): void {
  app.post<{ Params: { id: string } }>(
    "/api/attachments/:id/transcription/retry",
    async (request) => {
      const viewer = caller(request);
      const rawId = request.params.id;
      if (!/^\d{1,15}$/.test(rawId)) {
        throw new AppError("not_found", "Not found", 404);
      }
      const attachmentId = Number(rawId);

      const row = app.db.get<{
        kind: string;
        conversation_id: number;
        deleted_at: number | null;
        status: string | null;
      }>(
        `SELECT a.kind           AS kind,
                m.conversation_id AS conversation_id,
                m.deleted_at     AS deleted_at,
                t.status         AS status
           FROM attachments a
           JOIN messages m ON m.id = a.message_id
           LEFT JOIN transcriptions t ON t.attachment_id = a.id
          WHERE a.id = ?`,
        attachmentId,
      );

      if (row === undefined || row.deleted_at !== null) {
        throw new AppError("not_found", "Not found", 404);
      }
      if (!app.access.isMember(row.conversation_id, viewer.id)) {
        throw new AppError("not_found", "Not found", 404);
      }
      if (row.kind !== "voice" || row.status === null) {
        throw new AppError("not_found", "Not found", 404);
      }
      if (row.status !== "failed") {
        throw new AppError(
          "transcription_not_failed",
          "Only a failed transcription can be retried",
          409,
        );
      }

      const update = app.db.run(
        `UPDATE transcriptions
            SET status = 'pending',
                attempts = 0,
                error = NULL,
                started_at = NULL,
                finished_at = NULL
          WHERE attachment_id = ? AND status = 'failed'`,
        attachmentId,
      );
      if (update.changes !== 1) {
        // Another request retried it between the read and the write.
        throw new AppError(
          "transcription_not_failed",
          "Only a failed transcription can be retried",
          409,
        );
      }

      const result: TranscriptionRetryResult = {
        attachmentId,
        status: "pending",
        attempts: 0,
      };
      emitEvent(app.log, "transcription.retry", {
        attachmentId,
        userId: viewer.id,
        conversationId: row.conversation_id,
      });
      return result;
    },
  );
}
