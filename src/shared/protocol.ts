/**
 * The WebSocket protocol (`docs/02-architecture.md` §5).
 *
 * Frames are JSON. Server frames are built here and sent through the hub; client
 * frames are untrusted, so `parseClientFrame` validates them before anything
 * else touches the payload. Downstream streams import these unions and schemas
 * instead of editing this file.
 */
import { z } from "zod";
import type {
  Attachment,
  AttachmentId,
  ConversationId,
  Message,
  MessageId,
  Presence,
  Reaction,
  SessionId,
  TranscriptionStatus,
  UserId,
} from "./types.js";

const id = z.number().int().positive();

// --- DTO schemas -----------------------------------------------------------
// Annotated with the shared types, so a drift between `types.ts` and the wire
// schema is a compile error rather than a surprise at runtime.

const attachmentSchema: z.ZodType<Attachment> = z.object({
  id,
  kind: z.enum(["image", "gif", "voice"]),
  mime: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  url: z.string().min(1),
});

const reactionSchema: z.ZodType<Reaction> = z.object({
  emoji: z.string().min(1),
  userIds: z.array(id),
});

const messageSchema: z.ZodType<Message> = z.object({
  id,
  conversationId: id,
  authorId: id,
  body: z.string(),
  createdAt: z.number().int(),
  editedAt: z.number().int().nullable(),
  deletedAt: z.number().int().nullable(),
  attachments: z.array(attachmentSchema),
  mentions: z.array(id),
  reactions: z.array(reactionSchema),
});

// --- server → client -------------------------------------------------------

export type ServerFrame =
  | { t: "hello"; userId: UserId; serverTime: number }
  | { t: "message.new"; conversationId: ConversationId; message: Message }
  | { t: "message.updated"; conversationId: ConversationId; message: Message }
  | { t: "message.deleted"; conversationId: ConversationId; messageId: MessageId }
  | {
      t: "transcription.updated";
      attachmentId: AttachmentId;
      status: TranscriptionStatus;
      text: string | null;
    }
  | { t: "presence.changed"; userId: UserId; state: Presence }
  | { t: "typing"; conversationId: ConversationId; userId: UserId; until: number }
  /**
   * A member started or stopped recording a voice note. `until` is the expiry of
   * the state (refreshed while the recording continues), so a dropped socket
   * cannot leave a microphone badge stuck on.
   */
  | {
      t: "activity";
      conversationId: ConversationId;
      userId: UserId;
      kind: "recording";
      active: boolean;
      until: number;
    }
  | { t: "read.updated"; conversationId: ConversationId; userId: UserId; messageId: MessageId }
  | { t: "session.revoked"; sessionId: SessionId }
  /** A poll in the conversation changed (created, voted, option added, closed). */
  | { t: "poll.updated"; conversationId: ConversationId; pollId: number; action: "created" | "voted" | "option" | "closed" }
  /** A mini-app session in the conversation changed; clients refetch the session. */
  | {
      t: "miniapp.session.updated";
      conversationId: ConversationId;
      sessionId: number;
      stateVersion: number;
      actionSeq: number;
    };

export const serverFrameSchema: z.ZodType<ServerFrame> = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), userId: id, serverTime: z.number().int() }),
  z.object({ t: z.literal("message.new"), conversationId: id, message: messageSchema }),
  z.object({ t: z.literal("message.updated"), conversationId: id, message: messageSchema }),
  z.object({ t: z.literal("message.deleted"), conversationId: id, messageId: id }),
  z.object({
    t: z.literal("transcription.updated"),
    attachmentId: id,
    status: z.enum(["pending", "running", "done", "failed"]),
    text: z.string().nullable(),
  }),
  z.object({
    t: z.literal("presence.changed"),
    userId: id,
    state: z.enum(["online", "away", "offline"]),
  }),
  z.object({
    t: z.literal("typing"),
    conversationId: id,
    userId: id,
    until: z.number().int(),
  }),
  z.object({
    t: z.literal("activity"),
    conversationId: id,
    userId: id,
    kind: z.literal("recording"),
    active: z.boolean(),
    until: z.number().int(),
  }),
  z.object({
    t: z.literal("read.updated"),
    conversationId: id,
    userId: id,
    messageId: id,
  }),
  z.object({ t: z.literal("session.revoked"), sessionId: id }),
  z.object({
    t: z.literal("poll.updated"),
    conversationId: id,
    pollId: id,
    action: z.enum(["created", "voted", "option", "closed"]),
  }),
  z.object({
    t: z.literal("miniapp.session.updated"),
    conversationId: id,
    sessionId: id,
    stateVersion: z.number().int(),
    actionSeq: z.number().int(),
  }),
]);

// --- client → server -------------------------------------------------------

/** States the client may report; `offline` is derived by the server. */
export type ClientPresence = "online" | "away";

export type ClientFrame =
  | { t: "typing"; conversationId: ConversationId }
  | { t: "recording"; conversationId: ConversationId; active: boolean }
  | { t: "read"; conversationId: ConversationId; messageId: MessageId }
  | { t: "presence"; state: ClientPresence };

export const clientFrameSchema: z.ZodType<ClientFrame> = z.discriminatedUnion("t", [
  z.object({ t: z.literal("typing"), conversationId: id }),
  z.object({ t: z.literal("recording"), conversationId: id, active: z.boolean() }),
  z.object({ t: z.literal("read"), conversationId: id, messageId: id }),
  z.object({ t: z.literal("presence"), state: z.enum(["online", "away"]) }),
]);

/** Parses one raw WS message; returns null for anything that is not a valid frame. */
export function parseClientFrame(raw: string | Uint8Array): ClientFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
  } catch {
    return null;
  }
  const parsed = clientFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
