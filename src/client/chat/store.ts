/**
 * The chat surface's one store: conversation summaries, the message window per
 * conversation, optimistic sends, unread/divider state, presence, typing and
 * transcript state. REST owns history; the WebSocket feeds changes; every
 * action here is a named operation on that model.
 *
 * Ids are the only cursors (`FR-23`): `before` pages up, `after` closes a
 * reconnect gap. Soft-deleted messages never arrive from the server, so a
 * tombstone is drawn from `message.deleted` frames and from our own delete.
 */
import { computed, reactive, ref, watch, type ComputedRef, type Ref } from "vue";
import type { ServerFrame } from "../../shared/protocol";
import type {
  Attachment,
  ConversationId,
  Message,
  MessageId,
  Presence,
  TranscriptionStatus,
} from "../../shared/types";
import { ApiError, request } from "../api";
import { useSession } from "../session";
import { announce } from "../ui/status";
import type { DirectoryUser } from "../directory/types";
import type { DraftAttachment } from "./types";
import { readAllTranscripts, writeRecord } from "./idb";
import {
  handlePollUpdated,
  refreshPinsIfLoaded,
  resetGovernance,
} from "./governance";
import { handleMiniAppSessionUpdated, resetMiniAppsState } from "../miniapps/store";
import { sendFrame } from "./realtime";
import type {
  AttachmentTranscription,
  ConversationSummary,
  KnownPerson,
  MessagePreview,
  MessageView,
  PendingMessage,
  TranscriptState,
  TypingEntry,
} from "./types";

const PAGE_SIZE = 50;
const DEFAULT_TRANSCRIPT: TranscriptState = {
  status: "pending",
  text: null,
  error: null,
  language: null,
  confidence: null,
  retrying: false,
};

const conversations = ref<ConversationSummary[]>([]);
const channels = ref<ConversationSummary[]>([]);
const listsLoading = ref(true);
const listsError = ref<string | null>(null);

const currentId = ref<ConversationId | null>(null);
const messages = reactive<Record<number, MessageView[]>>({});
const hasMore = reactive<Record<number, boolean>>({});
const loadingOlder = reactive<Record<number, boolean>>({});
const loadingConversation = ref(false);
const conversationError = ref<string | null>(null);
const atBottom = ref(true);
const newSince = reactive<Record<number, number>>({});
const dividers = reactive<
  Record<number, { messageId: MessageId | null; atTop: boolean; count: number }>
>({});

const pending = reactive<Record<number, PendingMessage[]>>({});
const typing = reactive<Record<number, TypingEntry[]>>({});
const activity = reactive<Record<number, Record<number, { until: number }>>>({});
const presence = reactive<Record<number, Presence>>({});
const people = reactive<Record<number, KnownPerson>>({});
const transcripts = reactive<Record<number, TranscriptState>>({});

const highlightId = ref<MessageId | null>(null);
const focusRequest = ref<{ conversationId: ConversationId; messageId: MessageId; token: number } | null>(
  null,
);
const bottomRequest = ref(0);

/** Conversations whose loaded window is known to be behind (after a reconnect). */
const stale = new Set<number>();
/** Read cursors the socket had not accepted yet. */
const pendingReads = reactive<Record<number, MessageId>>({});
const loadingTokens = new Map<number, number>();
const peopleRequests = new Map<number, Promise<void>>();
const reactionBusy = new Set<MessageId>();
/** Attachments whose transcript a live frame has updated since page load. */
const liveTranscriptIds = new Set<number>();
let localIdCounter = 0;
let initialised = false;

function meId(): number {
  return useSession().me.value?.user.id ?? 0;
}

function amAdmin(): boolean {
  return useSession().me.value?.user.isAdmin === true;
}

function errorText(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return cause.message !== "" ? cause.message : fallback;
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return fallback;
}

// --- reads -----------------------------------------------------------------

function conversationOf(id: number | null): ConversationSummary | undefined {
  if (id === null) return undefined;
  return conversations.value.find((entry) => entry.id === id) ?? channels.value.find((entry) => entry.id === id);
}

const currentSummary = computed(() => conversationOf(currentId.value) ?? null);

function rememberSummaryPeople(summary: ConversationSummary): void {
  for (const member of summary.members) {
    people[member.id] ??= {
      id: member.id,
      handle: member.handle,
      displayName: member.displayName,
      avatarUrl: member.avatarUrl,
    };
  }
  if (summary.peer !== null) {
    people[summary.peer.id] ??= {
      id: summary.peer.id,
      handle: summary.peer.handle,
      displayName: summary.peer.displayName,
      avatarUrl: summary.peer.avatarUrl,
    };
    presence[summary.peer.id] ??= summary.peer.presence;
    // Agents have no presence; the public profile carries the kind.
    ensurePerson(summary.peer.id);
  }
}

function sortConversations(): void {
  const rank = (entry: ConversationSummary): number => entry.lastActivityAt * 10_000 + entry.id;
  conversations.value = [...conversations.value].sort((a, b) => rank(b) - rank(a));
}

async function loadLists(): Promise<void> {
  listsLoading.value = conversations.value.length === 0;
  listsError.value = null;
  try {
    const [own, directory] = await Promise.all([
      request<{ conversations: ConversationSummary[] }>("/api/conversations"),
      request<{ channels: ConversationSummary[] }>("/api/channels?includeArchived=true"),
    ]);
    conversations.value = own.conversations;
    channels.value = directory.channels;
    for (const summary of [...own.conversations, ...directory.channels]) {
      rememberSummaryPeople(summary);
    }
    sortConversations();
  } catch (cause) {
    listsError.value = errorText(cause, "Conversations couldn't load.");
  } finally {
    listsLoading.value = false;
  }
}

async function hydrateTranscriptCache(): Promise<void> {
  const rows = await readAllTranscripts();
  for (const row of rows) {
    if (transcripts[row.attachmentId] !== undefined) continue;
    transcripts[row.attachmentId] = {
      status: row.status,
      text: row.text,
      error: row.error ?? null,
      language: row.language ?? null,
      confidence: row.confidence ?? null,
      retrying: false,
    };
  }
}

function snapshotState(snapshot: AttachmentTranscription): TranscriptState {
  return {
    status: snapshot.status,
    text: snapshot.text,
    language: snapshot.language,
    confidence: snapshot.confidence,
    error: snapshot.status === "failed" ? "Transcription unavailable" : null,
    retrying: false,
  };
}

function cacheTranscript(attachmentId: number, state: TranscriptState): void {
  void writeRecord("transcripts", { attachmentId, ...state });
}

/**
 * The REST message view is the source of truth on load. A live frame that has
 * already updated this attachment stays newer for status/text, but the snapshot
 * may still supply the language/confidence the frame does not carry.
 */
function applyRestTranscriptions(message: MessageView): void {
  for (const attachment of message.attachments) {
    if (attachment.transcription === null) continue;
    const incoming = snapshotState(attachment.transcription);
    const current = transcripts[attachment.id];
    if (liveTranscriptIds.has(attachment.id) && current !== undefined) {
      const merged: TranscriptState = {
        ...current,
        language: current.language ?? incoming.language,
        confidence: current.confidence ?? incoming.confidence,
      };
      transcripts[attachment.id] = merged;
      cacheTranscript(attachment.id, merged);
      continue;
    }
    transcripts[attachment.id] = incoming;
    cacheTranscript(attachment.id, incoming);
  }
}

/**
 * A WS frame carries the shared `Message`, which has no transcription field.
 * Adopt an existing REST view's transcription for the same attachment ids, or
 * null for a brand-new message.
 */
function adoptFrameMessage(message: Message, existing?: MessageView): MessageView {
  const prior = new Map<number, AttachmentTranscription | null>();
  if (existing !== undefined) {
    for (const attachment of existing.attachments) prior.set(attachment.id, attachment.transcription);
  }
  return {
    ...message,
    attachments: message.attachments.map((attachment) => ({
      ...attachment,
      transcription: prior.get(attachment.id) ?? null,
    })),
  };
}

// --- opening and paging ----------------------------------------------------

function placeDivider(conversationId: number, unread: number): void {
  const list = messages[conversationId] ?? [];
  if (unread <= 0 || list.length === 0) {
    dividers[conversationId] = { messageId: null, atTop: false, count: 0 };
    return;
  }
  if (unread >= list.length) {
    dividers[conversationId] = { messageId: null, atTop: true, count: unread };
    return;
  }
  dividers[conversationId] = {
    messageId: list[list.length - unread]?.id ?? null,
    atTop: false,
    count: unread,
  };
}

async function loadLatest(conversationId: number, dividerUnread?: number): Promise<void> {
  const token = (loadingTokens.get(conversationId) ?? 0) + 1;
  loadingTokens.set(conversationId, token);
  loadingConversation.value = true;
  conversationError.value = null;
  try {
    const page = await request<{ messages: MessageView[]; hasMore: boolean }>(
      `/api/conversations/${conversationId}/messages?limit=${PAGE_SIZE}`,
    );
    if (loadingTokens.get(conversationId) !== token) return;
    messages[conversationId] = [...page.messages].reverse();
    hasMore[conversationId] = page.hasMore;
    stale.delete(conversationId);
    if (dividerUnread !== undefined) placeDivider(conversationId, dividerUnread);
    for (const message of page.messages) {
      applyRestTranscriptions(message);
      ensurePerson(message.authorId);
    }
  } catch (cause) {
    if (loadingTokens.get(conversationId) === token) {
      conversationError.value = errorText(cause, "That conversation couldn't open.");
    }
  } finally {
    if (loadingTokens.get(conversationId) === token) loadingConversation.value = false;
  }
}

async function openConversation(conversationId: number): Promise<void> {
  const summary = conversationOf(conversationId);
  if (summary === undefined) {
    conversationError.value = "That conversation isn't available to you.";
    currentId.value = null;
    return;
  }
  const switched = currentId.value !== conversationId;
  currentId.value = conversationId;
  conversationError.value = null;
  if (switched) newSince[conversationId] = 0;

  const firstLoad = messages[conversationId] === undefined;
  if (firstLoad || stale.has(conversationId)) {
    await loadLatest(conversationId, firstLoad ? summary.unreadCount : undefined);
  }
  if (summary.joined === false) {
    // Opening a channel created its membership row (`D-29`); the summary now lies.
    void loadLists();
  }
  markRead(conversationId);
}

/** Pages older history in; false when there is nothing older. */
async function loadOlder(conversationId: number = currentId.value ?? 0): Promise<boolean> {
  if (loadingOlder[conversationId] === true || hasMore[conversationId] !== true) return false;
  const list = messages[conversationId] ?? [];
  if (list.length === 0) return false;
  loadingOlder[conversationId] = true;
  try {
    const first = list[0]?.id;
    if (first === undefined) return false;
    const page = await request<{ messages: MessageView[]; hasMore: boolean }>(
      `/api/conversations/${conversationId}/messages?before=${first}&limit=${PAGE_SIZE}`,
    );
    const older = [...page.messages].reverse();
    messages[conversationId] = [...older, ...(messages[conversationId] ?? [])];
    hasMore[conversationId] = page.hasMore;
    for (const message of older) {
      applyRestTranscriptions(message);
      ensurePerson(message.authorId);
    }
    return older.length > 0;
  } catch {
    return false;
  } finally {
    loadingOlder[conversationId] = false;
  }
}

/** Appends anything newer than `afterId` (used to close a reconnect gap). */
async function loadAfter(conversationId: number, afterId: MessageId): Promise<number> {
  let cursor = afterId;
  let added = 0;
  for (let page = 0; page < 4; page += 1) {
    const answer = await request<{ messages: MessageView[]; hasMore: boolean }>(
      `/api/conversations/${conversationId}/messages?after=${cursor}&limit=${PAGE_SIZE}`,
    );
    if (answer.messages.length === 0) break;
    for (const message of answer.messages) {
      applyRestTranscriptions(message);
      if (insertMessage(conversationId, message)) added += 1;
      cursor = Math.max(cursor, message.id);
    }
    if (!answer.hasMore) break;
  }
  return added;
}

// --- messages --------------------------------------------------------------

function insertMessage(conversationId: number, message: MessageView): boolean {
  const list = messages[conversationId] ?? [];
  if (list.some((entry) => entry.id === message.id)) return false;
  messages[conversationId] = [...list, message].sort((a, b) => a.id - b.id);
  return true;
}

function replaceMessage(conversationId: number, message: MessageView): boolean {
  const list = messages[conversationId] ?? [];
  const index = list.findIndex((entry) => entry.id === message.id);
  if (index === -1) {
    if (stale.has(conversationId)) return false;
    return insertMessage(conversationId, message);
  }
  const next = [...list];
  next[index] = message;
  messages[conversationId] = next;
  return true;
}

function toPreview(message: Message): MessagePreview {
  return {
    id: message.id,
    authorId: message.authorId,
    createdAt: message.createdAt,
    body: message.body,
    attachmentKinds: message.attachments.map((attachment) => attachment.kind),
  };
}

function updateSummaryWith(conversationId: number, message: Message): void {
  const summary = conversationOf(conversationId);
  if (summary === undefined) return;
  if (summary.lastMessage === null || message.id >= summary.lastMessage.id) {
    summary.lastMessage = toPreview(message);
    summary.lastActivityAt = Math.max(summary.lastActivityAt, message.createdAt);
    sortConversations();
  }
}

function pendingFor(conversationId: number): PendingMessage[] {
  return pending[conversationId] ?? [];
}

function releaseDraftUrls(entry: PendingMessage): void {
  for (const attachment of entry.attachments) {
    if (typeof attachment.localUrl === "string" && attachment.localUrl.startsWith("blob:")) {
      URL.revokeObjectURL(attachment.localUrl);
    }
  }
}

function removePending(conversationId: number, clientNonce: string): void {
  const list = pendingFor(conversationId);
  const removed = list.find((entry) => entry.clientNonce === clientNonce);
  if (removed !== undefined) releaseDraftUrls(removed);
  const next = list.filter((entry) => entry.clientNonce !== clientNonce);
  if (next.length === 0) delete pending[conversationId];
  else pending[conversationId] = next;
}

function findPending(conversationId: number, clientNonce: string): PendingMessage | undefined {
  return pendingFor(conversationId).find((entry) => entry.clientNonce === clientNonce);
}

function sameAttachmentIds(a: DraftAttachment[], b: Attachment[]): boolean {
  if (a.length !== b.length) return false;
  const ids = [...a.map((entry) => entry.id)].sort((x, y) => x - y);
  const other = [...b.map((entry) => entry.id)].sort((x, y) => x - y);
  return ids.every((value, index) => value === other[index]);
}

/** Binds a `message.new` frame to the optimistic bubble that caused it. */
function claimPendingByMessage(conversationId: number, message: Message): void {
  if (message.authorId !== meId()) return;
  const candidate = pendingFor(conversationId).find(
    (entry) =>
      entry.body === message.body.trim() &&
      sameAttachmentIds(entry.attachments, message.attachments) &&
      Math.abs(message.createdAt - entry.createdAt) < 5 * 60_000,
  );
  if (candidate !== undefined) removePending(conversationId, candidate.clientNonce);
}

function settlePending(conversationId: number, clientNonce: string, message: MessageView): void {
  removePending(conversationId, clientNonce);
  applyRestTranscriptions(message);
  // The frame for this send arrived first in the common case and is already in
  // the list; replacing it with the REST copy keeps the transcription field.
  if (!replaceMessage(conversationId, message)) insertMessage(conversationId, message);
  updateSummaryWith(conversationId, message);
}

/**
 * Sends text and/or already-uploaded drafts. The return value says "accepted by
 * the store"; a failure keeps a retryable bubble instead of losing the text.
 */
async function sendMessage(input: {
  body: string;
  attachments?: DraftAttachment[];
}): Promise<boolean> {
  const conversationId = currentId.value;
  if (conversationId === null) return false;
  const body = input.body.trim();
  const attachments = input.attachments ?? [];
  if (body === "" && attachments.length === 0) return false;

  const clientNonce = crypto.randomUUID();
  const optimistic: PendingMessage = {
    localId: (localIdCounter -= 1),
    clientNonce,
    conversationId,
    body,
    attachments,
    createdAt: Date.now(),
    status: "sending",
    error: null,
  };
  pending[conversationId] = [...pendingFor(conversationId), optimistic];
  newSince[conversationId] = 0;
  dividers[conversationId] = { messageId: null, atTop: false, count: 0 };
  bottomRequest.value += 1;

  try {
    const answer = await request<{ message: MessageView; clientNonce: string | null }>(
      `/api/conversations/${conversationId}/messages`,
      {
        method: "POST",
        json: {
          ...(body === "" ? {} : { body }),
          ...(attachments.length === 0
            ? {}
            : { attachmentIds: attachments.map((attachment) => attachment.id) }),
          clientNonce,
        },
      },
    );
    settlePending(conversationId, clientNonce, answer.message);
    if (conversationId === currentId.value && atBottom.value) markRead(conversationId);
    return true;
  } catch (cause) {
    const entry = findPending(conversationId, clientNonce);
    if (entry !== undefined) {
      entry.status = "failed";
      entry.error = errorText(cause, "The message didn't send.");
    }
    announce(entry?.error ?? "The message didn't send.");
    return true;
  }
}

async function retryPending(conversationId: number, clientNonce: string): Promise<void> {
  const entry = findPending(conversationId, clientNonce);
  if (entry === undefined || entry.status === "sending") return;
  entry.status = "sending";
  entry.error = null;
  try {
    const answer = await request<{ message: MessageView; clientNonce: string | null }>(
      `/api/conversations/${conversationId}/messages`,
      {
        method: "POST",
        json: {
          ...(entry.body === "" ? {} : { body: entry.body }),
          ...(entry.attachments.length === 0
            ? {}
            : { attachmentIds: entry.attachments.map((attachment) => attachment.id) }),
          clientNonce,
        },
      },
    );
    settlePending(conversationId, clientNonce, answer.message);
  } catch (cause) {
    entry.status = "failed";
    entry.error = errorText(cause, "The message didn't send.");
  }
}

async function editMessage(messageId: MessageId, body: string): Promise<void> {
  const answer = await request<{ message: MessageView }>(`/api/messages/${messageId}`, {
    method: "PATCH",
    json: { body },
  });
  applyRestTranscriptions(answer.message);
  replaceMessage(answer.message.conversationId, answer.message);
  updateSummaryWith(answer.message.conversationId, answer.message);
}

async function deleteMessage(messageId: MessageId): Promise<void> {
  await request<{ ok: true }>(`/api/messages/${messageId}`, { method: "DELETE" });
  const conversationId = findConversationForMessage(messageId);
  if (conversationId !== null) {
    const target = messages[conversationId]?.find((entry) => entry.id === messageId);
    if (target !== undefined) target.deletedAt = Date.now();
    const summary = conversationOf(conversationId);
    if (summary?.lastMessage?.id === messageId) void loadLists();
  }
}

function findConversationForMessage(messageId: MessageId): number | null {
  for (const [key, list] of Object.entries(messages)) {
    if (list.some((entry) => entry.id === messageId)) return Number(key);
  }
  return currentId.value;
}

async function toggleReaction(messageId: MessageId, emoji: string): Promise<void> {
  if (reactionBusy.has(messageId)) return;
  reactionBusy.add(messageId);
  try {
    const answer = await request<{ message: MessageView }>(`/api/messages/${messageId}/reactions`, {
      method: "POST",
      json: { emoji },
    });
    applyRestTranscriptions(answer.message);
    replaceMessage(answer.message.conversationId, answer.message);
  } catch (cause) {
    announce(errorText(cause, "The reaction didn't change."));
  } finally {
    reactionBusy.delete(messageId);
  }
}

// --- read cursors and typing ----------------------------------------------

function flushReads(): void {
  const entries = Object.entries(pendingReads);
  for (const [key, messageId] of entries) {
    const conversationId = Number(key);
    if (sendFrame({ t: "read", conversationId, messageId })) delete pendingReads[conversationId];
  }
}

function requestRead(conversationId: number, messageId: MessageId): void {
  const existing = pendingReads[conversationId];
  if (existing === undefined || messageId > existing) pendingReads[conversationId] = messageId;
  flushReads();
}

/** Marks the open conversation read through `lastMessageId` (never backwards). */
function markRead(conversationId: number = currentId.value ?? 0): void {
  if (conversationId === 0) return;
  const summary = conversationOf(conversationId);
  if (summary !== undefined) {
    summary.unreadCount = 0;
    summary.unreadMentions = 0;
  }
  newSince[conversationId] = 0;
  const last = messages[conversationId]?.at(-1)?.id;
  if (last !== undefined) requestRead(conversationId, last);
}

let lastTypingSentAt = 0;

function notifyTyping(): void {
  const conversationId = currentId.value;
  if (conversationId === null) return;
  const kind = currentSummary.value?.kind;
  if (kind === "channel" || kind === "self") return;
  const now = Date.now();
  if (now - lastTypingSentAt < 3_000) return;
  lastTypingSentAt = now;
  sendFrame({ t: "typing", conversationId });
}

/** Announces a voice recording only in DMs and groups (`FR-48`, `D-45`). */
function setRecording(conversationId: number, active: boolean): void {
  const summary = conversationOf(conversationId);
  if (summary === undefined) return;
  if (summary.kind !== "dm" && summary.kind !== "group") return;
  sendFrame({ t: "recording", conversationId, active });
}

function setAtBottom(value: boolean): void {
  atBottom.value = value;
  if (value && currentId.value !== null && document.visibilityState !== "hidden") {
    markRead(currentId.value);
  }
}

// --- people ----------------------------------------------------------------

function ensurePerson(userId: number): void {
  const known = people[userId];
  // A summary seed has no `kind`; fetch it once so agent messages can be marked.
  if (
    userId === 0 ||
    (known !== undefined && known.kind !== undefined) ||
    peopleRequests.has(userId)
  ) {
    return;
  }
  const pendingRequest = request<{ user: DirectoryUser }>(`/api/users/${userId}`)
    .then((payload) => {
      const user = payload.user;
      people[user.id] = {
        id: user.id,
        handle: user.handle,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        kind: user.kind ?? "person",
      };
      presence[user.id] = user.presence;
    })
    .catch(() => undefined)
    .finally(() => {
      peopleRequests.delete(userId);
    });
  peopleRequests.set(userId, pendingRequest);
}

function personOf(userId: number): KnownPerson | undefined {
  return people[userId];
}

function presenceOf(userId: number, fallback: Presence = "offline"): Presence {
  return presence[userId] ?? fallback;
}

// --- conversations --------------------------------------------------------

async function openDm(userId: number): Promise<ConversationSummary> {
  const answer = await request<{ conversation: ConversationSummary }>("/api/conversations", {
    method: "POST",
    json: { kind: "dm", userId },
  });
  conversations.value = [answer.conversation, ...conversations.value.filter((entry) => entry.id !== answer.conversation.id)];
  rememberSummaryPeople(answer.conversation);
  return answer.conversation;
}

async function createGroup(name: string, memberIds: number[]): Promise<ConversationSummary> {
  const answer = await request<{ conversation: ConversationSummary }>("/api/conversations", {
    method: "POST",
    json: { kind: "group", name, memberIds },
  });
  conversations.value = [answer.conversation, ...conversations.value.filter((entry) => entry.id !== answer.conversation.id)];
  rememberSummaryPeople(answer.conversation);
  return answer.conversation;
}

/** Replaces one summary in place, for a membership change the server answered. */
function mergeSummary(summary: ConversationSummary): void {
  if (conversations.value.some((entry) => entry.id === summary.id)) {
    conversations.value = conversations.value.map((entry) =>
      entry.id === summary.id ? summary : entry,
    );
  }
  if (channels.value.some((entry) => entry.id === summary.id)) {
    channels.value = channels.value.map((entry) => (entry.id === summary.id ? summary : entry));
  }
  rememberSummaryPeople(summary);
  sortConversations();
}

/** Any member may add (`FR-12`, `D-53`); the server enforces the current rule. */
async function addMembers(conversationId: number, userIds: number[]): Promise<void> {
  if (userIds.length === 0) return;
  const answer = await request<{ conversation: ConversationSummary }>(
    `/api/conversations/${conversationId}`,
    { method: "PATCH", json: { add: userIds } },
  );
  mergeSummary(answer.conversation);
  void loadLists();
}

/** The group owner only (`FR-12`, `D-53`, `D-54`). */
async function removeMember(conversationId: number, userId: number): Promise<void> {
  const answer = await request<{ conversation: ConversationSummary }>(
    `/api/conversations/${conversationId}`,
    { method: "PATCH", json: { remove: [userId] } },
  );
  mergeSummary(answer.conversation);
  void loadLists();
}

/** Leaves a group; the group disappears from this reader's list at once. */
async function leaveGroup(conversationId: number): Promise<void> {
  await request<{ kind: string }>(`/api/conversations/${conversationId}/leave`, {
    method: "POST",
  });
  conversations.value = conversations.value.filter((entry) => entry.id !== conversationId);
  if (currentId.value === conversationId) currentId.value = null;
  for (const entry of pendingFor(conversationId)) releaseDraftUrls(entry);
  delete messages[conversationId];
  delete hasMore[conversationId];
  delete loadingOlder[conversationId];
  delete dividers[conversationId];
  delete newSince[conversationId];
  delete pending[conversationId];
  delete typing[conversationId];
  delete activity[conversationId];
  stale.delete(conversationId);
  void loadLists();
}

// --- search jumps ---------------------------------------------------------

/**
 * Opens a hit's conversation and brings its message into view. The server has no
 * "around an id" page, so an older target is reached by paging `before` until
 * the loaded window covers it (bounded), a newer one by `after`.
 */
async function focusMessage(conversationId: ConversationId, messageId: MessageId): Promise<void> {
  if (conversationOf(conversationId) === undefined) {
    announce("That message's conversation isn't available to you.");
    return;
  }
  if (currentId.value !== conversationId) await openConversation(conversationId);
  let list = messages[conversationId] ?? [];
  if (list.length === 0) {
    await loadLatest(conversationId);
    list = messages[conversationId] ?? [];
  }
  const last = list.at(-1)?.id;
  if (last !== undefined && messageId > last) await loadAfter(conversationId, last);
  for (let guard = 0; guard < 20; guard += 1) {
    const first = messages[conversationId]?.[0]?.id;
    if (first === undefined || first <= messageId) break;
    if ((await loadOlder(conversationId)) === false) break;
  }
  focusRequest.value = { conversationId, messageId, token: Date.now() + Math.random() };
  highlightId.value = messageId;
}

function requestScrollBottom(): void {
  bottomRequest.value += 1;
}

// --- frames ---------------------------------------------------------------

function pruneTyping(conversationId: number): TypingEntry[] {
  const now = Date.now();
  const list = (typing[conversationId] ?? []).filter((entry) => entry.until > now);
  typing[conversationId] = list;
  return list;
}

function applyFrame(frame: ServerFrame): void {
  switch (frame.t) {
    case "hello":
      break;
    case "message.new": {
      const conversationId = frame.conversationId;
      const message = frame.message;
      if (conversationOf(conversationId) === undefined) void loadLists();
      claimPendingByMessage(conversationId, message);
      const view = adoptFrameMessage(message);
      if (!insertMessage(conversationId, view)) break;
      ensurePerson(message.authorId);
      updateSummaryWith(conversationId, view);
      const summary = conversationOf(conversationId);
      const mine = message.authorId === meId();
      const watching = conversationId === currentId.value;
      const seen = watching && atBottom.value && document.visibilityState !== "hidden";
      if (summary !== undefined && !mine && !seen) {
        summary.unreadCount += 1;
        if (message.mentions.includes(meId())) summary.unreadMentions += 1;
      }
      if (watching) {
        if (seen) markRead(conversationId);
        else if (!mine) newSince[conversationId] = (newSince[conversationId] ?? 0) + 1;
        if (atBottom.value) requestScrollBottom();
      }
      break;
    }
    case "message.updated": {
      const existing = messages[frame.conversationId]?.find(
        (entry) => entry.id === frame.message.id,
      );
      const view = adoptFrameMessage(frame.message, existing);
      replaceMessage(frame.conversationId, view);
      updateSummaryWith(frame.conversationId, view);
      refreshPinsIfLoaded(frame.conversationId);
      break;
    }
    case "message.deleted": {
      const list = messages[frame.conversationId] ?? [];
      const target = list.find((entry) => entry.id === frame.messageId);
      if (target !== undefined) target.deletedAt = Date.now();
      const summary = conversationOf(frame.conversationId);
      if (summary?.lastMessage?.id === frame.messageId) void loadLists();
      refreshPinsIfLoaded(frame.conversationId);
      break;
    }
    case "poll.updated": {
      void handlePollUpdated(frame.conversationId, frame.pollId, frame.action);
      break;
    }
    case "miniapp.session.updated": {
      handleMiniAppSessionUpdated(frame);
      break;
    }
    case "transcription.updated": {
      const previous = transcripts[frame.attachmentId];
      const next: TranscriptState = {
        status: frame.status,
        text: frame.text,
        language: frame.status === "done" ? (previous?.language ?? null) : null,
        confidence: frame.status === "done" ? (previous?.confidence ?? null) : null,
        error: frame.status === "failed" ? "Transcription unavailable" : null,
        retrying: false,
      };
      transcripts[frame.attachmentId] = next;
      liveTranscriptIds.add(frame.attachmentId);
      cacheTranscript(frame.attachmentId, next);
      break;
    }
    case "presence.changed": {
      presence[frame.userId] = frame.state;
      for (const summary of conversations.value) {
        if (summary.peer !== null && summary.peer.id === frame.userId) {
          summary.peer = { ...summary.peer, presence: frame.state };
        }
      }
      break;
    }
    case "typing": {
      if (frame.userId === meId()) break;
      const kept = pruneTyping(frame.conversationId).filter((entry) => entry.userId !== frame.userId);
      kept.push({ userId: frame.userId, until: frame.until });
      typing[frame.conversationId] = kept;
      break;
    }
    case "activity": {
      if (frame.kind !== "recording") break;
      const entries = { ...(activity[frame.conversationId] ?? {}) };
      if (frame.active && frame.until > Date.now()) {
        entries[frame.userId] = { until: frame.until };
      } else {
        delete entries[frame.userId];
      }
      activity[frame.conversationId] = entries;
      break;
    }
    case "read.updated": {
      if (frame.userId === meId() && conversationOf(frame.conversationId) !== undefined) {
        const summary = conversationOf(frame.conversationId);
        if (summary !== undefined) {
          summary.unreadCount = 0;
          summary.unreadMentions = 0;
        }
        newSince[frame.conversationId] = 0;
      }
      break;
    }
    case "session.revoked":
      // The socket layer signs the session out and routes; nothing to model.
      break;
  }
}

function transcriptFor(attachmentId: number): TranscriptState {
  return transcripts[attachmentId] ?? DEFAULT_TRANSCRIPT;
}

async function retryTranscription(attachmentId: number): Promise<void> {
  const state = transcripts[attachmentId] ?? (transcripts[attachmentId] = { ...DEFAULT_TRANSCRIPT });
  if (state.retrying) return;
  state.retrying = true;
  state.error = null;
  try {
    await request<{ attachmentId: number; status: TranscriptionStatus; attempts: number }>(
      `/api/attachments/${attachmentId}/transcription/retry`,
      { method: "POST" },
    );
    state.status = "pending";
    state.text = null;
    state.language = null;
    state.confidence = null;
    state.retrying = false;
    cacheTranscript(attachmentId, state);
    announce("Transcription queued again.");
  } catch (cause) {
    state.retrying = false;
    state.error = errorText(cause, "The transcription couldn't be queued again.");
    announce(state.error);
  }
}

// --- connection lifecycle -------------------------------------------------

async function resume(): Promise<void> {
  await loadLists();
  for (const key of Object.keys(messages)) {
    const id = Number(key);
    if (id !== currentId.value) stale.add(id);
  }
  const conversationId = currentId.value;
  if (conversationId === null) return;
  if (conversationOf(conversationId) === undefined) {
    currentId.value = null;
    announce("That conversation is no longer available.");
    return;
  }
  const list = messages[conversationId] ?? [];
  const last = list.at(-1)?.id;
  if (last === undefined) {
    await loadLatest(conversationId);
  } else {
    try {
      const added = await loadAfter(conversationId, last);
      if (added > 0) {
        stale.delete(conversationId);
        if (atBottom.value) requestScrollBottom();
        else newSince[conversationId] = (newSince[conversationId] ?? 0) + added;
      }
    } catch {
      conversationError.value = "New messages couldn't be fetched.";
    }
  }
  if (atBottom.value) markRead(conversationId);
}

function onRealtimeOpen(reconnected: boolean): void {
  flushReads();
  if (reconnected) void resume();
}

function onRealtimeDropped(): void {
  void loadLists().then(() => {
    if (currentId.value !== null && conversationOf(currentId.value) === undefined) {
      currentId.value = null;
      announce("You were removed from that conversation.");
    }
  });
}

async function init(): Promise<void> {
  if (initialised) return;
  initialised = true;
  void hydrateTranscriptCache();
  await loadLists();
}

/**
 * Clears every conversation-scoped value. Runs when the authenticated account
 * changes (sign-out, revocation, another person signing in on the same page):
 * no summary, message, transcript or pending draft from the previous account may
 * survive into the next session.
 */
function resetState(): void {
  for (const list of Object.values(pending)) {
    for (const entry of list) releaseDraftUrls(entry);
  }
  conversations.value = [];
  channels.value = [];
  listsLoading.value = true;
  listsError.value = null;
  currentId.value = null;
  loadingConversation.value = false;
  conversationError.value = null;
  atBottom.value = true;
  highlightId.value = null;
  focusRequest.value = null;
  for (const key of Object.keys(messages)) delete messages[Number(key)];
  for (const key of Object.keys(hasMore)) delete hasMore[Number(key)];
  for (const key of Object.keys(loadingOlder)) delete loadingOlder[Number(key)];
  for (const key of Object.keys(newSince)) delete newSince[Number(key)];
  for (const key of Object.keys(dividers)) delete dividers[Number(key)];
  for (const key of Object.keys(pending)) delete pending[Number(key)];
  for (const key of Object.keys(typing)) delete typing[Number(key)];
  for (const key of Object.keys(activity)) delete activity[Number(key)];
  for (const key of Object.keys(presence)) delete presence[Number(key)];
  for (const key of Object.keys(people)) delete people[Number(key)];
  for (const key of Object.keys(transcripts)) delete transcripts[Number(key)];
  for (const key of Object.keys(pendingReads)) delete pendingReads[Number(key)];
  stale.clear();
  loadingTokens.clear();
  peopleRequests.clear();
  reactionBusy.clear();
  liveTranscriptIds.clear();
  resetGovernance();
  resetMiniAppsState();
  lastTypingSentAt = 0;
  initialised = false;
}

/** The full surface `useChat()` publishes; named here, never `ReturnType`. */
export interface ChatStore {
  conversations: Ref<ConversationSummary[]>;
  channels: Ref<ConversationSummary[]>;
  listsLoading: Ref<boolean>;
  listsError: Ref<string | null>;
  currentId: Ref<ConversationId | null>;
  currentSummary: ComputedRef<ConversationSummary | null>;
  messages: Record<number, MessageView[]>;
  hasMore: Record<number, boolean>;
  loadingOlder: Record<number, boolean>;
  loadingConversation: Ref<boolean>;
  conversationError: Ref<string | null>;
  atBottom: Ref<boolean>;
  newSince: Record<number, number>;
  dividers: Record<number, { messageId: MessageId | null; atTop: boolean; count: number }>;
  pending: Record<number, PendingMessage[]>;
  typing: Record<number, TypingEntry[]>;
  activity: Record<number, Record<number, { until: number }>>;
  presence: Record<number, Presence>;
  people: Record<number, KnownPerson>;
  transcripts: Record<number, TranscriptState>;
  highlightId: Ref<MessageId | null>;
  focusRequest: Ref<{ conversationId: ConversationId; messageId: MessageId; token: number } | null>;
  bottomRequest: Ref<number>;
  meId(): number;
  amAdmin(): boolean;
  conversationOf(id: number | null): ConversationSummary | undefined;
  init(): Promise<void>;
  loadLists(): Promise<void>;
  openConversation(conversationId: number): Promise<void>;
  loadOlder(conversationId?: number): Promise<boolean>;
  setAtBottom(value: boolean): void;
  pendingFor(conversationId: number): PendingMessage[];
  sendMessage(input: { body: string; attachments?: DraftAttachment[] }): Promise<boolean>;
  retryPending(conversationId: number, clientNonce: string): Promise<void>;
  editMessage(messageId: MessageId, body: string): Promise<void>;
  deleteMessage(messageId: MessageId): Promise<void>;
  toggleReaction(messageId: MessageId, emoji: string): Promise<void>;
  openDm(userId: number): Promise<ConversationSummary>;
  createGroup(name: string, memberIds: number[]): Promise<ConversationSummary>;
  addMembers(conversationId: number, userIds: number[]): Promise<void>;
  removeMember(conversationId: number, userId: number): Promise<void>;
  leaveGroup(conversationId: number): Promise<void>;
  ensurePerson(userId: number): void;
  personOf(userId: number): KnownPerson | undefined;
  presenceOf(userId: number, fallback?: Presence): Presence;
  notifyTyping(): void;
  setRecording(conversationId: number, active: boolean): void;
  transcriptFor(attachmentId: number): TranscriptState;
  retryTranscription(attachmentId: number): Promise<void>;
  focusMessage(conversationId: ConversationId, messageId: MessageId): Promise<void>;
  applyFrame(frame: ServerFrame): void;
  onRealtimeOpen(reconnected: boolean): void;
  onRealtimeDropped(): void;
}

export function useChat(): ChatStore {
  return {
    // state
    conversations,
    channels,
    listsLoading,
    listsError,
    currentId,
    currentSummary,
    messages,
    hasMore,
    loadingOlder,
    loadingConversation,
    conversationError,
    atBottom,
    newSince,
    dividers,
    pending,
    typing,
    activity,
    presence,
    people,
    transcripts,
    highlightId,
    focusRequest,
    bottomRequest,
    // derived
    meId,
    amAdmin,
    conversationOf,
    // reads
    init,
    loadLists,
    openConversation,
    loadOlder,
    setAtBottom,
    pendingFor,
    // writes
    sendMessage,
    retryPending,
    editMessage,
    deleteMessage,
    toggleReaction,
    openDm,
    createGroup,
    addMembers,
    removeMember,
    leaveGroup,
    // people and typing
    ensurePerson,
    personOf,
    presenceOf,
    notifyTyping,
    setRecording,
    // transcripts
    transcriptFor,
    retryTranscription,
    // navigation
    focusMessage,
    // realtime
    applyFrame,
    onRealtimeOpen,
    onRealtimeDropped,
  };
}

// The account that owns this store's data. A change is a different person (or
// none): everything conversation-scoped is dropped before the next surface
// renders. Module scope because the chat page may already be unmounted (the
// sign-out happened on the settings page).
const sessionUserId = computed(() => useSession().me.value?.user.id ?? null);
let lastSessionUserId: number | null = sessionUserId.value;

watch(sessionUserId, (userId) => {
  if (userId === lastSessionUserId) return;
  const signedOut = userId === null;
  const switchedAccount = lastSessionUserId !== null && userId !== lastSessionUserId;
  lastSessionUserId = userId;
  // `null → id` is the first profile probe of this page; there is nothing of
  // another account to drop. A switch between two accounts, or a sign-out, is.
  if (signedOut || switchedAccount) resetState();
});
