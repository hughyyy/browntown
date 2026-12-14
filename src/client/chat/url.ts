/**
 * Conversation addressing. The router belongs to SHELL and has no `/c/:id`
 * record yet, so this module captures that path *when it is first imported*
 * (ChatPage → ChatRoot is evaluated while the router is still being built, so
 * the document still holds the original URL) and the chat surface uses a
 * `?c=<id>` query for everything after the first paint. Switching a
 * conversation writes `/?c=<id>`; `/c/<id>` deep links open once and normalise
 * to the query form.
 */
const CONVERSATION_PATH = /^\/c\/(\d+)\/?$/;

function readConversationPath(): number | null {
  if (typeof window === "undefined") return null;
  const match = CONVERSATION_PATH.exec(window.location.pathname);
  if (match === null || match[1] === undefined) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

let earlyConversationId: number | null = readConversationPath();

/** The `/c/:id` this document was opened with, consumed once. */
export function takeInitialConversationId(): number | null {
  const id = earlyConversationId;
  earlyConversationId = null;
  return id;
}

/** Reads a `?c=` value (router query entries are `string | string[] | null`). */
export function parseConversationQuery(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
