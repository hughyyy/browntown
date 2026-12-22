/**
 * Host side of the mini-app bridge v1 (`docs/09-miniapps.md` §6, §14.3).
 *
 * The iframe is sandboxed with `allow-scripts` only, so every request crosses
 * `postMessage`. This host:
 * - accepts messages only from that iframe's `contentWindow`;
 * - validates the v1 envelope, method names, types and size caps;
 * - relays calls to the REST API and maps failures to `{code, message}`;
 * - sends `host.ready` on load and `session.updated` with a fresh session view
 *   after WS pokes and after its own mutations.
 *
 * Nothing from the app is forwarded verbatim to the server.
 */
import { z } from "zod";
import type {
  GamePayout,
  GameSessionView,
  MiniAppPermission,
  Presence,
} from "../../shared/types";
import type { DirectoryUser, AccountKind } from "../directory/types";
import { ApiError, request } from "../api";
import { ensureFlair } from "../chat/governance";
import { uploadFile, UploadFailure } from "../chat/media";
import { conversationTitle } from "../chat/present";
import { useChat } from "../chat/store";
import type { ConversationSummary, DraftAttachment } from "../chat/types";
import {
  applyDraftAttachment,
  fetchDraftPreview,
  getDraftLocalBlob,
} from "../chat/draft-bridge";
import { useSession } from "../session";
import { useTheme } from "../theme/useTheme";
import * as miniApi from "./api";
import {
  attachmentIdFromInput,
  attachGateFailure,
  uploadAttachedImage,
  validateAttachBlob,
} from "./attach";
import { materializeImageDataUrl } from "./launch-image";
import { refreshSessions } from "./store";

const MAX_STATE_BYTES = 4_096;
const MAX_PRIVATE_BYTES = 2_048;
const MAX_ACTION_TYPE_CHARS = 32;
const MAX_ACTION_PAYLOAD_BYTES = 2_048;
const MAX_STORAGE_KEY_CHARS = 64;
const MAX_STORAGE_VALUE_BYTES = 8_192;
const MAX_REQUEST_ID_CHARS = 128;

const encoder = new TextEncoder();
const kindCache = new Map<number, AccountKind>();
const kindRequests = new Map<number, Promise<AccountKind>>();

const requestEnvelopeSchema = z.object({
  v: z.literal(1),
  id: z.string().min(1).max(MAX_REQUEST_ID_CHARS),
  kind: z.literal("req"),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const paramsSchema = z.record(z.string(), z.unknown());

const payoutSchema = z.object({
  userId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

class BridgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}

export interface BridgeErrorPayload {
  code: string;
  message: string;
}

function bridgeErrorPayload(cause: unknown): BridgeErrorPayload {
  if (cause instanceof BridgeError) return { code: cause.code, message: cause.message };
  if (cause instanceof ApiError) {
    return {
      code: cause.code !== "" ? cause.code : `http_${cause.status}`,
      message: cause.message !== "" ? cause.message : "The request failed.",
    };
  }
  if (cause instanceof Error && cause.message !== "") {
    return { code: "internal", message: cause.message };
  }
  return { code: "internal", message: "The request failed." };
}

function jsonByteSize(value: unknown): number | null {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return null;
  }
  if (text === undefined) return null;
  return encoder.encode(text).byteLength;
}

function intParam(
  value: unknown,
  field: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
  code = "validation",
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new BridgeError(code, `${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function storageKeyParam(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    [...value].length > MAX_STORAGE_KEY_CHARS
  ) {
    throw new BridgeError(
      "validation",
      `key must be a non-empty string of at most ${MAX_STORAGE_KEY_CHARS} characters.`,
    );
  }
  return value;
}

function jsonValueParam(
  value: unknown,
  field: string,
  maxBytes: number,
): number {
  const size = jsonByteSize(value);
  if (size === null) throw new BridgeError("validation", `${field} must be JSON-serialisable.`);
  if (size > maxBytes) {
    throw new BridgeError("payload_too_large", `${field} exceeds ${maxBytes} bytes.`);
  }
  return size;
}

async function effectiveFlair(userId: number): Promise<string | null> {
  if (userId <= 0) return null;
  const view = await ensureFlair(userId);
  return view?.effective ?? null;
}

async function memberKind(userId: number): Promise<AccountKind> {
  const known = useChat().personOf(userId)?.kind;
  if (known !== undefined) {
    kindCache.set(userId, known);
    return known;
  }
  const cached = kindCache.get(userId);
  if (cached !== undefined) return cached;
  const inFlight = kindRequests.get(userId);
  if (inFlight !== undefined) return inFlight;
  const task = request<{ user: DirectoryUser }>(`/api/users/${userId}`)
    .then((answer) => {
      const kind: AccountKind = answer.user.kind ?? "person";
      kindCache.set(userId, kind);
      return kind;
    })
    .catch((): AccountKind => "person")
    .finally(() => {
      kindRequests.delete(userId);
    });
  kindRequests.set(userId, task);
  return task;
}

interface BridgeMember {
  id: number;
  displayName: string;
  flair: string | null;
  avatarUrl: string | null;
  presence: Presence;
  kind: AccountKind;
}

async function buildMembers(summary: ConversationSummary): Promise<BridgeMember[]> {
  const chat = useChat();
  return Promise.all(
    summary.members.map(async (member) => {
      const [flair, kind] = await Promise.all([
        effectiveFlair(member.id),
        memberKind(member.id),
      ]);
      const fallback: Presence =
        summary.kind === "dm" && summary.peer?.id === member.id
          ? summary.peer.presence
          : "offline";
      return {
        id: member.id,
        displayName: member.displayName,
        flair,
        avatarUrl: member.avatarUrl,
        presence: kind === "agent" ? "offline" : chat.presenceOf(member.id, fallback),
        kind,
      };
    }),
  );
}

export interface BridgeHostOptions {
  iframe: HTMLIFrameElement;
  sessionId: number;
  appId: string;
  conversationId: number;
  permissions: readonly MiniAppPermission[];
  initialSession?: GameSessionView | null;
  /** Called whenever the host has a fresher session view (panel header / state). */
  onSession?: (session: GameSessionView) => void;
  /** Called after the app's `close` request has been answered. */
  onClose?: () => void;
}

export class MiniAppBridgeHost {
  private readonly iframe: HTMLIFrameElement;
  private readonly sessionId: number;
  private readonly appId: string;
  private readonly conversationId: number;
  private readonly permissions: ReadonlySet<MiniAppPermission>;
  private readonly onSession: ((session: GameSessionView) => void) | undefined;
  private readonly onClose: (() => void) | undefined;
  private currentSession: GameSessionView | null;
  private sessionToken = 0;
  private readyAttempts = 0;
  private readyTimer = 0;
  private readyAcknowledged = false;
  private disposed = false;

  private readonly onMessage = (event: MessageEvent): void => {
    this.handleMessage(event);
  };

  constructor(options: BridgeHostOptions) {
    this.iframe = options.iframe;
    this.sessionId = options.sessionId;
    this.appId = options.appId;
    this.conversationId = options.conversationId;
    this.permissions = new Set(options.permissions);
    this.currentSession = options.initialSession ?? null;
    this.onSession = options.onSession;
    this.onClose = options.onClose;
    window.addEventListener("message", this.onMessage);
    // A module app that top-level-awaits `host.ready` can delay its own load
    // event; repeating the event until the app makes its first request keeps
    // both cases working (the reference bridge ignores duplicates).
    this.startReadyLoop();
    if (this.currentSession === null) void this.refreshFromEvent();
  }

  /** Called from the iframe's `load` event. */
  sendReady(): void {
    if (this.disposed) return;
    this.sendEvent("host.ready", { sessionId: this.sessionId, appId: this.appId });
  }

  private startReadyLoop(): void {
    this.sendReady();
    this.readyTimer = window.setInterval(() => {
      if (this.disposed || this.readyAcknowledged || this.readyAttempts >= 50) {
        window.clearInterval(this.readyTimer);
        this.readyTimer = 0;
        return;
      }
      this.readyAttempts += 1;
      this.sendReady();
    }, 100);
  }

  /** Refetch after a WS `miniapp.session.updated` frame for this session. */
  async refreshFromEvent(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.refreshAndNotify();
    } catch {
      // The next frame or the app's `session` call recovers the view.
    }
  }

  /** Apply a session the panel already fetched (e.g. after Join). */
  applySession(session: GameSessionView): void {
    if (this.disposed) return;
    this.currentSession = session;
    this.onSession?.(session);
    this.sendEvent("session.updated", session);
  }

  notifyThemeChanged(): void {
    if (this.disposed) return;
    this.sendEvent("theme.changed", this.buildTheme());
  }

  async notifyMembersChanged(): Promise<void> {
    if (this.disposed) return;
    try {
      const members = await buildMembers(this.conversationSummary());
      if (!this.disposed) this.sendEvent("members.changed", { members });
    } catch {
      // The member list is also returned by `members` on demand.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.readyTimer !== 0) {
      window.clearInterval(this.readyTimer);
      this.readyTimer = 0;
    }
    window.removeEventListener("message", this.onMessage);
  }

  private handleMessage(event: MessageEvent): void {
    if (this.disposed) return;
    if (event.source !== this.iframe.contentWindow) return;
    const parsed = requestEnvelopeSchema.safeParse(event.data);
    if (!parsed.success) return;
    if (!this.readyAcknowledged) {
      this.readyAcknowledged = true;
      if (this.readyTimer !== 0) {
        window.clearInterval(this.readyTimer);
        this.readyTimer = 0;
      }
    }
    const { id, method } = parsed.data;
    if (method.length > 64) {
      this.respondError(id, new BridgeError("unknown_method", "Unknown bridge method."));
      return;
    }
    let params: Record<string, unknown> = {};
    if (parsed.data.params !== undefined) {
      const parsedParams = paramsSchema.safeParse(parsed.data.params);
      if (!parsedParams.success) {
        this.respondError(id, new BridgeError("validation", "params must be an object."));
        return;
      }
      params = parsedParams.data;
    }
    void this.dispatch(method, params).then(
      (result) => {
        this.respondOk(id, result);
        if (method === "close" || method === "attach") {
          window.setTimeout(() => {
            if (!this.disposed) this.onClose?.();
          }, 0);
        }
      },
      (cause: unknown) => {
        this.respondError(id, cause);
      },
    );
  }

  private async dispatch(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    switch (method) {
      case "ctx":
        return this.buildCtx();
      case "members":
        this.requirePermission("members");
        return { members: await buildMembers(this.conversationSummary()) };
      case "balance":
        this.requirePermission("members");
        return this.callBalance(params);
      case "session":
        return this.fetchSession();
      case "stake":
        this.requirePermission("stake");
        return this.callStake(params);
      case "state":
        this.requirePermission("state");
        return this.callState(params);
      case "state.private":
        this.requirePermission("state");
        return this.callPrivateState(params);
      case "action":
        this.requirePermission("state");
        return this.callAction(params);
      case "settle":
        this.requirePermission("settle");
        return this.callSettle(params);
      case "storage.get":
        this.requirePermission("storage");
        return this.callStorageGet(params);
      case "storage.set":
        this.requirePermission("storage");
        return this.callStorageSet(params);
      case "attach":
        this.requirePermission("attach");
        return this.callAttach(params);
      case "close":
        return { ok: true };
      default:
        throw new BridgeError("unknown_method", `Unknown bridge method: ${method}`);
    }
  }

  private requirePermission(permission: MiniAppPermission): void {
    if (!this.permissions.has(permission)) {
      throw new BridgeError(
        "forbidden",
        `The app does not have the "${permission}" permission.`,
      );
    }
  }

  private viewerId(): number {
    const me = useSession().me.value;
    if (me === null) throw new BridgeError("unauthorized", "Not signed in.");
    return me.user.id;
  }

  private conversationSummary(): ConversationSummary {
    const summary = useChat().conversationOf(this.conversationId);
    if (summary === undefined) {
      throw new BridgeError("not_found", "That conversation is not available.");
    }
    return summary;
  }

  private buildTheme(): { mode: "dark" | "light"; palette: string } {
    const theme = useTheme();
    return {
      mode: theme.isDark.value ? "dark" : "light",
      palette: theme.themeName.value,
    };
  }

  private async buildCtx(): Promise<unknown> {
    const session = await this.ensureSession();
    const summary = this.conversationSummary();
    const me = useSession().me.value;
    if (me === null) throw new BridgeError("unauthorized", "Not signed in.");
    const [members, viewerFlair, launch] = await Promise.all([
      buildMembers(summary),
      effectiveFlair(me.user.id),
      this.buildLaunch(session),
    ]);
    return {
      sessionId: this.sessionId,
      appId: this.appId,
      conversation: {
        id: summary.id,
        name: conversationTitle(summary, me.user.id),
        kind: summary.kind,
      },
      viewer: {
        id: me.user.id,
        displayName: me.user.displayName,
        flair: viewerFlair,
        avatarUrl: me.user.avatarUrl,
      },
      members,
      theme: this.buildTheme(),
      day: new Date().toISOString().slice(0, 10),
      limits: { maxStake: session.maxStake },
      launch,
    };
  }

  /**
   * `ctx.launch`: the session input object (opaque to the framework) plus, for
   * a draft-editing app whose input names an `attachmentId`, `imageDataUrl` /
   * `imageMime` materialised by the host (`docs/09-miniapps.md` §15).
   */
  private async buildLaunch(session: GameSessionView): Promise<Record<string, unknown>> {
    const raw = session.input;
    const launch: Record<string, unknown> =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? { ...(raw as Record<string, unknown>) }
        : {};
    const attachmentId = attachmentIdFromInput(raw);
    if (attachmentId === null) return launch;
    try {
      let mime: string | null = null;
      let dataUrl: string | null = null;
      const local = await getDraftLocalBlob(this.conversationId, attachmentId);
      if (local !== null) {
        dataUrl = await materializeImageDataUrl(local);
        if (dataUrl !== null) mime = local.type;
      }
      if (dataUrl === null) {
        const preview = await fetchDraftPreview(attachmentId);
        if (preview !== null) {
          dataUrl = await materializeImageDataUrl(preview);
          if (dataUrl !== null) mime = preview.type;
        }
      }
      if (dataUrl !== null) {
        launch.imageDataUrl = dataUrl;
        if (mime !== null) {
          const normalized = (mime.split(";")[0] ?? "").trim().toLowerCase();
          if (normalized !== "") launch.imageMime = normalized;
        }
      }
    } catch {
      // An unreadable/absent draft simply omits imageDataUrl.
    }
    return launch;
  }

  private async callBalance(params: Record<string, unknown>): Promise<unknown> {
    const viewer = this.viewerId();
    const userId =
      params.userId === undefined
        ? viewer
        : intParam(params.userId, "userId", 1, Number.MAX_SAFE_INTEGER);
    if (userId !== viewer) {
      const summary = this.conversationSummary();
      if (!summary.members.some((member) => member.id === userId)) {
        throw new BridgeError("forbidden", "That person is not a member of this conversation.");
      }
    }
    const view = await miniApi.getUserBalance(userId);
    return { userId: view.userId, balance: view.balance };
  }

  private async ensureSession(): Promise<GameSessionView> {
    if (this.currentSession !== null) return this.currentSession;
    return this.fetchSession();
  }

  private async fetchSession(): Promise<GameSessionView> {
    const session = await miniApi.getMiniAppSession(this.sessionId);
    if (!this.disposed) {
      this.currentSession = session;
      this.onSession?.(session);
    }
    return session;
  }

  private async refreshAndNotify(): Promise<GameSessionView> {
    const token = ++this.sessionToken;
    const session = await miniApi.getMiniAppSession(this.sessionId);
    if (!this.disposed && token === this.sessionToken) {
      this.currentSession = session;
      this.onSession?.(session);
      this.sendEvent("session.updated", session);
    }
    return this.currentSession ?? session;
  }

  private async openPlayerSession(): Promise<GameSessionView> {
    const viewer = this.viewerId();
    let session = await this.ensureSession();
    const isPlayer = (candidate: GameSessionView): boolean =>
      candidate.players.some((player) => player.userId === viewer);
    if (session.status !== "open" || !isPlayer(session)) {
      // The cached copy may predate a join/close from another tab; refresh
      // before refusing so the host does not reject a valid call.
      session = await this.fetchSession();
    }
    if (session.status !== "open") {
      throw new BridgeError("session_closed", "This session is closed.");
    }
    if (!isPlayer(session)) {
      throw new BridgeError("not_in_session", "Join the session before playing.");
    }
    return session;
  }

  private async callStake(params: Record<string, unknown>): Promise<unknown> {
    const session = await this.openPlayerSession();
    const amount = intParam(params.amount, "amount", 1, session.maxStake);
    const answer = await miniApi.stakeMiniAppSession(this.sessionId, amount);
    await this.refreshAndNotify();
    void refreshSessions(this.conversationId);
    return { staked: answer.staked, balance: answer.balance };
  }

  private async callState(params: Record<string, unknown>): Promise<unknown> {
    await this.openPlayerSession();
    if (!("blob" in params)) {
      throw new BridgeError("validation", "blob is required.");
    }
    jsonValueParam(params.blob, "blob", MAX_STATE_BYTES);
    const answer = await miniApi.setMiniAppState(this.sessionId, params.blob);
    await this.refreshAndNotify();
    void refreshSessions(this.conversationId);
    return { version: answer.version };
  }

  private async callPrivateState(params: Record<string, unknown>): Promise<unknown> {
    await this.openPlayerSession();
    if (!("blob" in params)) {
      throw new BridgeError("validation", "blob is required.");
    }
    jsonValueParam(params.blob, "blob", MAX_PRIVATE_BYTES);
    await miniApi.setMiniAppPrivateState(this.sessionId, params.blob);
    await this.refreshAndNotify();
    void refreshSessions(this.conversationId);
    return { ok: true };
  }

  private async callAction(params: Record<string, unknown>): Promise<unknown> {
    await this.openPlayerSession();
    const type = params.type;
    if (
      typeof type !== "string" ||
      type.length === 0 ||
      [...type].length > MAX_ACTION_TYPE_CHARS
    ) {
      throw new BridgeError(
        "validation",
        `type must be a non-empty string of at most ${MAX_ACTION_TYPE_CHARS} characters.`,
      );
    }
    const input: miniApi.MiniAppActionInput = { type };
    if ("payload" in params) {
      jsonValueParam(params.payload, "payload", MAX_ACTION_PAYLOAD_BYTES);
      input.payload = params.payload;
    }
    const answer = await miniApi.appendMiniAppAction(this.sessionId, input);
    await this.refreshAndNotify();
    void refreshSessions(this.conversationId);
    return { seq: answer.seq };
  }

  private async callSettle(params: Record<string, unknown>): Promise<unknown> {
    const viewer = this.viewerId();
    const session = await this.fetchSession();
    if (viewer !== session.ownerId) {
      throw new BridgeError("not_owner", "Only the session owner can settle.");
    }
    if (session.status === "settled") {
      throw new BridgeError("already_settled", "This session is already settled.");
    }
    if (session.status !== "open") {
      throw new BridgeError("session_closed", "This session is closed.");
    }
    if (!Array.isArray(params.payouts)) {
      throw new BridgeError("invalid_payout", "payouts must be an array.");
    }
    const payouts: GamePayout[] = params.payouts.map((entry: unknown) => {
      const payout = payoutSchema.safeParse(entry);
      if (!payout.success) {
        throw new BridgeError(
          "invalid_payout",
          "Each payout needs a positive userId and a non-negative integer amount.",
        );
      }
      const { userId, amount } = payout.data;
      if (!session.players.some((player) => player.userId === userId)) {
        throw new BridgeError("invalid_payout", "Every payee must be a player in this session.");
      }
      return { userId, amount };
    });
    const total = payouts.reduce((sum, payout) => sum + payout.amount, 0);
    if (!Number.isSafeInteger(total)) {
      throw new BridgeError("invalid_payout", "Payout total is too large.");
    }
    const limit = session.maxPayout > 0 ? session.maxPayout : session.pot;
    if (total > limit) {
      if (session.maxPayout > 0) {
        throw new BridgeError(
          "payout_exceeds_limit",
          `Payout total ${total} exceeds the app's limit of ${session.maxPayout}.`,
        );
      }
      throw new BridgeError(
        "payout_exceeds_pot",
        `Payout total ${total} exceeds the pot of ${session.pot}.`,
      );
    }
    const updated = await miniApi.settleMiniAppSession(this.sessionId, payouts);
    this.applySession(updated);
    void refreshSessions(this.conversationId);
    return { ok: true };
  }

  private async callStorageGet(params: Record<string, unknown>): Promise<unknown> {
    const key = storageKeyParam(params.key);
    const answer = await miniApi.getMiniAppStorage(
      this.appId,
      this.conversationId,
      key,
    );
    return { value: answer.value ?? null };
  }

  private async callStorageSet(params: Record<string, unknown>): Promise<unknown> {
    const key = storageKeyParam(params.key);
    if (!("value" in params)) {
      throw new BridgeError("validation", "value is required.");
    }
    jsonValueParam(params.value, "value", MAX_STORAGE_VALUE_BYTES);
    await miniApi.setMiniAppStorage(
      this.appId,
      this.conversationId,
      key,
      params.value,
    );
    return { ok: true };
  }

  private async callAttach(params: Record<string, unknown>): Promise<unknown> {
    const session = await this.openPlayerSession();
    const gate = attachGateFailure(this.permissions.has("attach"), session.status);
    if (gate !== null) throw new BridgeError(gate.code, gate.message);
    if (session.ownerId !== this.viewerId()) {
      throw new BridgeError("not_owner", "Only the session owner can attach.");
    }
    if ("caption" in params && params.caption !== undefined) {
      if (typeof params.caption !== "string" || [...params.caption].length > 8_000) {
        throw new BridgeError(
          "validation",
          "caption must be a string of at most 8000 characters.",
        );
      }
    }
    const validated = await validateAttachBlob(params.blob);
    if (!validated.ok) throw new BridgeError(validated.code, validated.message);
    let attachment: DraftAttachment;
    try {
      attachment = await uploadAttachedImage(validated.blob, uploadFile);
    } catch (cause) {
      if (cause instanceof UploadFailure) {
        throw new BridgeError(
          cause.code !== "" ? cause.code : `http_${cause.status}`,
          cause.message,
        );
      }
      throw cause;
    }
    const completed = await miniApi.completeMiniAppSession(this.sessionId);
    applyDraftAttachment(
      this.conversationId,
      attachmentIdFromInput(session.input),
      attachment,
      validated.blob,
    );
    this.applySession(completed);
    void refreshSessions(this.conversationId);
    return { attachmentId: attachment.id };
  }

  private respondOk(id: string, result: unknown): void {
    this.post({
      v: 1,
      id,
      kind: "res",
      ok: true,
      result: result === undefined ? {} : result,
    });
  }

  private respondError(id: string, cause: unknown): void {
    this.post({
      v: 1,
      id,
      kind: "res",
      ok: false,
      error: bridgeErrorPayload(cause),
    });
  }

  private sendEvent(event: string, data?: unknown): void {
    const message: Record<string, unknown> = { v: 1, kind: "event", event };
    if (data !== undefined) message.data = data;
    this.post(message);
  }

  private post(message: Record<string, unknown>): void {
    const target = this.iframe.contentWindow;
    if (target === null) return;
    try {
      target.postMessage(message, "*");
    } catch {
      // The iframe navigated away or was torn down.
    }
  }
}
