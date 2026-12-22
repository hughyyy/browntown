/**
 * Client state and calls for governance features (`FR-53`…`FR-63`):
 * polls, pins, channel surfaces, flair and tokens.
 *
 * Kept outside the chat store so the chat surface owns only messages and
 * conversation summaries. Every cache is keyed by its domain id and is reset
 * when the signed-in account changes.
 */
import { reactive } from "vue";
import type {
  FlairView,
  PinnedMessageView,
  PollChoice,
  PollKind,
  PollView,
  TokenBalanceView,
} from "../../shared/types";
import { ApiError, request } from "../api";
import { useSession } from "../session";

/** Default prices shown in the UI copy (`FR-57`, `FR-62`). */
export const POLL_COST = 5;
export const PIN_COST = 5;
export const UNPIN_COST = 5;
export const PIN_SWAP_COST = 5;

export interface ChannelSurface {
  topic: string | null;
  backgroundUrl: string | null;
}

export interface CreatePollInput {
  kind: PollKind;
  choice: PollChoice;
  question: string;
  options?: string[];
  durationHours?: number;
}

export type PollUpdateAction = "created" | "voted" | "option" | "closed";

export const pollsByConversation = reactive<Record<number, PollView[]>>({});
export const pollsLoading = reactive<Record<number, boolean>>({});
export const pollsError = reactive<Record<number, string | null>>({});

export const pinsByConversation = reactive<Record<number, PinnedMessageView[]>>({});
export const pinsLoading = reactive<Record<number, boolean>>({});
export const pinsError = reactive<Record<number, string | null>>({});

export const surfaces = reactive<Record<number, ChannelSurface>>({});
export const surfacesLoading = reactive<Record<number, boolean>>({});
export const surfacesError = reactive<Record<number, string | null>>({});

export const flairs = reactive<Record<number, FlairView>>({});
export const balances = reactive<Record<number, TokenBalanceView>>({});

const pollRequests = new Map<number, Promise<void>>();
const pinRequests = new Map<number, Promise<void>>();
const surfaceRequests = new Map<number, Promise<void>>();
const flairRequests = new Map<number, Promise<FlairView | null>>();
const balanceRequests = new Map<number, Promise<TokenBalanceView | null>>();

/** Turns any failure into display text, with the governance codes spelled out. */
export function governanceError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    switch (cause.code) {
      case "insufficient_tokens":
        return "Not enough tokens for this action.";
      case "pin_limit":
        return "This conversation already has 5 pinned messages.";
      case "poll_closed":
        return "That poll is closed.";
      case "transfer_to_self":
        return "You can't send tokens to yourself.";
      case "recipient_not_person":
        return "Tokens can only be sent to people.";
      case "invalid_amount":
        return "Enter a whole number greater than zero.";
      case "not_pinned":
        return "That message isn't pinned.";
      default:
        return cause.message !== "" ? cause.message : fallback;
    }
  }
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return fallback;
}

export function isInsufficientTokens(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 409 && cause.code === "insufficient_tokens";
}

function upsertPoll(poll: PollView): void {
  const list = pollsByConversation[poll.conversationId];
  if (list === undefined) {
    pollsByConversation[poll.conversationId] = [poll];
    return;
  }
  const index = list.findIndex((entry) => entry.id === poll.id);
  if (index === -1) {
    pollsByConversation[poll.conversationId] = [...list, poll].sort((a, b) => a.id - b.id);
    return;
  }
  const next = [...list];
  next[index] = poll;
  pollsByConversation[poll.conversationId] = next;
}

// --- polls -----------------------------------------------------------------

export async function ensurePolls(conversationId: number, force = false): Promise<void> {
  if (!force && pollsByConversation[conversationId] !== undefined) return;
  const inFlight = pollRequests.get(conversationId);
  if (inFlight !== undefined) return inFlight;
  pollsLoading[conversationId] = true;
  pollsError[conversationId] = null;
  const task = (async () => {
    try {
      const answer = await request<{ polls: PollView[] }>(
        `/api/conversations/${conversationId}/polls`,
      );
      pollsByConversation[conversationId] = answer.polls;
    } catch (cause) {
      pollsError[conversationId] = governanceError(cause, "Polls couldn't load.");
    } finally {
      pollsLoading[conversationId] = false;
      pollRequests.delete(conversationId);
    }
  })();
  pollRequests.set(conversationId, task);
  return task;
}

export async function createPoll(conversationId: number, input: CreatePollInput): Promise<PollView> {
  const answer = await request<{ poll: PollView }>(`/api/conversations/${conversationId}/polls`, {
    method: "POST",
    json: input,
  });
  upsertPoll(answer.poll);
  return answer.poll;
}

export async function votePoll(pollId: number, optionIds: number[]): Promise<PollView> {
  const answer = await request<{ poll: PollView }>(`/api/polls/${pollId}/votes`, {
    method: "POST",
    json: { optionIds },
  });
  upsertPoll(answer.poll);
  return answer.poll;
}

export async function addPollOption(pollId: number, label: string): Promise<PollView> {
  const answer = await request<{ poll: PollView }>(`/api/polls/${pollId}/options`, {
    method: "POST",
    json: { label },
  });
  upsertPoll(answer.poll);
  return answer.poll;
}

export async function closePoll(pollId: number): Promise<PollView> {
  const answer = await request<{ poll: PollView }>(`/api/polls/${pollId}/close`, {
    method: "POST",
  });
  upsertPoll(answer.poll);
  return answer.poll;
}

/** Reacts to a live `poll.updated` frame: refetch the poll (or the list). */
export async function handlePollUpdated(
  conversationId: number,
  pollId: number,
  action: PollUpdateAction,
): Promise<void> {
  if (action === "created") {
    if (pollsByConversation[conversationId] !== undefined) {
      await ensurePolls(conversationId, true);
    }
    return;
  }
  if (pollsByConversation[conversationId] === undefined) return;
  try {
    const answer = await request<{ poll: PollView }>(`/api/polls/${pollId}`);
    upsertPoll(answer.poll);
  } catch {
    // A missed refresh is recovered when the polls panel is opened again.
  }
}

// --- pins ------------------------------------------------------------------

export async function ensurePins(conversationId: number, force = false): Promise<void> {
  if (!force && pinsByConversation[conversationId] !== undefined) return;
  const inFlight = pinRequests.get(conversationId);
  if (inFlight !== undefined) return inFlight;
  pinsLoading[conversationId] = true;
  pinsError[conversationId] = null;
  const task = (async () => {
    try {
      const answer = await request<{ pins: PinnedMessageView[] }>(
        `/api/conversations/${conversationId}/pins`,
      );
      pinsByConversation[conversationId] = answer.pins;
    } catch (cause) {
      pinsError[conversationId] = governanceError(cause, "Pinned messages couldn't load.");
    } finally {
      pinsLoading[conversationId] = false;
      pinRequests.delete(conversationId);
    }
  })();
  pinRequests.set(conversationId, task);
  return task;
}

/** Refetches pins only for a conversation the UI has already loaded. */
export function refreshPinsIfLoaded(conversationId: number): void {
  if (pinsByConversation[conversationId] === undefined) return;
  void ensurePins(conversationId, true);
}

export async function pinMessage(
  messageId: number,
  conversationId: number,
  replaceMessageId?: number,
): Promise<PinnedMessageView[]> {
  const body = replaceMessageId === undefined ? {} : { replaceMessageId };
  const answer = await request<{ pins: PinnedMessageView[] }>(`/api/messages/${messageId}/pin`, {
    method: "POST",
    json: body,
  });
  pinsByConversation[conversationId] = answer.pins;
  return answer.pins;
}

export async function unpinMessage(messageId: number, conversationId: number): Promise<void> {
  await request<{ ok: boolean }>(`/api/messages/${messageId}/pin`, { method: "DELETE" });
  await ensurePins(conversationId, true);
}

// --- channel surface -------------------------------------------------------

export async function ensureSurface(conversationId: number, force = false): Promise<void> {
  if (!force && surfaces[conversationId] !== undefined) return;
  const inFlight = surfaceRequests.get(conversationId);
  if (inFlight !== undefined) return inFlight;
  surfacesLoading[conversationId] = true;
  surfacesError[conversationId] = null;
  const task = (async () => {
    try {
      const answer = await request<ChannelSurface>(`/api/conversations/${conversationId}/surface`);
      surfaces[conversationId] = answer;
    } catch (cause) {
      surfacesError[conversationId] = governanceError(cause, "The channel surface couldn't load.");
    } finally {
      surfacesLoading[conversationId] = false;
      surfaceRequests.delete(conversationId);
    }
  })();
  surfaceRequests.set(conversationId, task);
  return task;
}

// --- flair -----------------------------------------------------------------

export async function ensureFlair(userId: number): Promise<FlairView | null> {
  if (userId <= 0) return null;
  const cached = flairs[userId];
  if (cached !== undefined) return cached;
  const inFlight = flairRequests.get(userId);
  if (inFlight !== undefined) return inFlight;
  const task = request<FlairView>(`/api/users/${userId}/flair`)
    .then((view) => {
      flairs[userId] = view;
      return view;
    })
    .catch(() => null)
    .finally(() => {
      flairRequests.delete(userId);
    });
  flairRequests.set(userId, task);
  return task;
}

/** Saves the signed-in user's own flair (`FR-58`). */
export async function setMyFlair(flair: string | null): Promise<FlairView> {
  const answer = await request<{ flair: FlairView }>("/api/me/flair", {
    method: "PATCH",
    json: { flair },
  });
  const meId = useSession().me.value?.user.id ?? 0;
  if (meId > 0) flairs[meId] = answer.flair;
  return answer.flair;
}

// --- tokens ----------------------------------------------------------------

export async function ensureBalance(userId: number): Promise<TokenBalanceView | null> {
  if (userId <= 0) return null;
  const cached = balances[userId];
  if (cached !== undefined) return cached;
  const inFlight = balanceRequests.get(userId);
  if (inFlight !== undefined) return inFlight;
  const task = request<TokenBalanceView>(`/api/tokens/user/${userId}`)
    .then((view) => {
      balances[userId] = view;
      return view;
    })
    .catch(() => null)
    .finally(() => {
      balanceRequests.delete(userId);
    });
  balanceRequests.set(userId, task);
  return task;
}

export async function transferTokens(
  toUserId: number,
  amount: number,
): Promise<{ from: TokenBalanceView; to: TokenBalanceView }> {
  const answer = await request<{ from: TokenBalanceView; to: TokenBalanceView }>(
    "/api/tokens/transfer",
    { method: "POST", json: { toUserId, amount } },
  );
  balances[answer.from.userId] = answer.from;
  balances[answer.to.userId] = answer.to;
  return answer;
}

/** Drops every governance cache when the signed-in account changes. */
export function resetGovernance(): void {
  for (const key of Object.keys(pollsByConversation)) delete pollsByConversation[Number(key)];
  for (const key of Object.keys(pollsLoading)) delete pollsLoading[Number(key)];
  for (const key of Object.keys(pollsError)) delete pollsError[Number(key)];
  for (const key of Object.keys(pinsByConversation)) delete pinsByConversation[Number(key)];
  for (const key of Object.keys(pinsLoading)) delete pinsLoading[Number(key)];
  for (const key of Object.keys(pinsError)) delete pinsError[Number(key)];
  for (const key of Object.keys(surfaces)) delete surfaces[Number(key)];
  for (const key of Object.keys(surfacesLoading)) delete surfacesLoading[Number(key)];
  for (const key of Object.keys(surfacesError)) delete surfacesError[Number(key)];
  for (const key of Object.keys(flairs)) delete flairs[Number(key)];
  for (const key of Object.keys(balances)) delete balances[Number(key)];
  pollRequests.clear();
  pinRequests.clear();
  surfaceRequests.clear();
  flairRequests.clear();
  balanceRequests.clear();
}
