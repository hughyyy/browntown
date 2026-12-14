/** Formatting the chat surface shares: local clocks, day labels, previews. */
import type { AttachmentKind } from "../../shared/types";
import type { ConversationSummary, MessagePreview } from "./types";

const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DAY = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const DAY_WITH_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const MONTH_DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const MONTH_DAY_YEAR = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** Local wall clock, e.g. "4:32 pm" (the reader's locale decides). */
export function clockTime(epochMs: number): string {
  return TIME.format(epochMs);
}

/** A stable local-day key for separators and grouping. */
export function dayKey(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** "Today", "Yesterday", then the weekday and date, in local time. */
export function dayLabel(epochMs: number, now: number = Date.now()): string {
  const today = dayKey(now);
  if (dayKey(epochMs) === today) return "Today";
  const yesterday = dayKey(now - 86_400_000);
  if (dayKey(epochMs) === yesterday) return "Yesterday";
  const sameYear = new Date(epochMs).getFullYear() === new Date(now).getFullYear();
  return sameYear ? DAY.format(epochMs) : DAY_WITH_YEAR.format(epochMs);
}

/** Short local date for list rows: "12 May", with the year when it is not this one. */
export function shortDate(epochMs: number, now: number = Date.now()): string {
  const sameYear = new Date(epochMs).getFullYear() === new Date(now).getFullYear();
  return sameYear ? MONTH_DAY.format(epochMs) : MONTH_DAY_YEAR.format(epochMs);
}

/** "0:07" / "1:23" / "10:00". */
export function durationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** What a conversation is called for this reader. */
export function conversationTitle(summary: ConversationSummary, meId: number): string {
  if (summary.kind === "self") return "Notes to self";
  if (summary.kind === "dm") {
    if (summary.peer !== null) return summary.peer.displayName;
    const other = summary.members.find((member) => member.id !== meId);
    return other?.displayName ?? "Direct message";
  }
  return summary.name ?? (summary.kind === "channel" ? "Channel" : "Group");
}

/** The avatar a conversation row shows; DMs borrow the peer's, self its owner's. */
export function conversationAvatar(summary: ConversationSummary): string | null {
  if (summary.avatarUrl !== null) return summary.avatarUrl;
  if (summary.kind === "self") return summary.members[0]?.avatarUrl ?? null;
  return summary.kind === "dm" ? (summary.peer?.avatarUrl ?? null) : null;
}

const KIND_PREFIX: Record<AttachmentKind, string> = {
  image: "📷 Photo",
  gif: "GIF",
  voice: "🎤 Voice message",
};

/** `FR-13`'s preview line: the text, else the attachment's word. */
export function previewText(preview: MessagePreview | null): string {
  if (preview === null) return "";
  const body = preview.body.replace(/\s+/g, " ").trim();
  if (body !== "") return body;
  const kinds = preview.attachmentKinds;
  if (kinds.length === 0) return "";
  return kinds.map((kind) => KIND_PREFIX[kind]).join(" · ");
}

export interface MentionPart {
  text: string;
  handle: string | null;
}

const MENTION = /(^|[\s([{])@([a-z0-9_]{3,32})\b/g;

/** Splits plain text into text runs and `@handle` tokens for rendering. */
export function splitMentions(body: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let cursor = 0;
  MENTION.lastIndex = 0;
  let match = MENTION.exec(body);
  while (match !== null) {
    const lead = match[1] ?? "";
    const handle = match[2] ?? "";
    const tokenStart = (match.index ?? 0) + lead.length;
    if (tokenStart > cursor) parts.push({ text: body.slice(cursor, tokenStart), handle: null });
    parts.push({ text: `@${handle}`, handle });
    cursor = tokenStart + handle.length + 1;
    match = MENTION.exec(body);
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor), handle: null });
  return parts;
}
