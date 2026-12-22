/**
 * Mini-app client state: app lists, per-conversation session lists, the open
 * session panel and the session-changed signal used by the host bridge.
 *
 * REST owns the truth; the WS `miniapp.session.updated` frame refreshes the
 * loaded session list and pokes the open panel's bridge host, which refetches
 * the session and forwards `session.updated` to the iframe.
 */
import { reactive, ref } from "vue";
import type { GameSessionView, MiniAppView } from "../../shared/types";
import * as api from "./api";

export interface MiniAppSessionFrame {
  conversationId: number;
  sessionId: number;
  stateVersion: number;
  actionSeq: number;
}

export interface ActiveMiniAppPanel {
  sessionId: number;
  conversationId: number;
  appId: string;
}

export const appsByConversation = reactive<Record<number, MiniAppView[]>>({});
export const appsLoading = reactive<Record<number, boolean>>({});
export const appsError = reactive<Record<number, string | null>>({});

export const sessionsByConversation = reactive<Record<number, GameSessionView[]>>({});

export const activePanel = ref<ActiveMiniAppPanel | null>(null);

const appRequests = new Map<number, Promise<MiniAppView[]>>();
const sessionListRequests = new Map<number, Promise<GameSessionView[]>>();
const appTokens = new Map<number, number>();
const sessionListTokens = new Map<number, number>();
const sessionListeners = new Map<number, Set<() => void>>();

function errorText(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return fallback;
}

/** Loads (or returns the cached) enabled-app list for one conversation. */
export async function ensureApps(
  conversationId: number,
  force = false,
): Promise<MiniAppView[]> {
  if (!force) {
    const cached = appsByConversation[conversationId];
    if (cached !== undefined) return cached;
    const inFlight = appRequests.get(conversationId);
    if (inFlight !== undefined) return inFlight;
  }
  const token = (appTokens.get(conversationId) ?? 0) + 1;
  appTokens.set(conversationId, token);
  appsLoading[conversationId] = true;
  appsError[conversationId] = null;
  const task = api
    .listMiniApps(conversationId)
    .then((apps) => {
      if (appTokens.get(conversationId) === token) {
        appsByConversation[conversationId] = apps;
      }
      return apps;
    })
    .catch((cause: unknown) => {
      if (appTokens.get(conversationId) === token) {
        appsError[conversationId] = errorText(cause, "Mini-apps couldn't load.");
      }
      throw cause;
    })
    .finally(() => {
      if (appRequests.get(conversationId) === task) {
        appRequests.delete(conversationId);
      }
      if (appTokens.get(conversationId) === token) {
        appsLoading[conversationId] = false;
      }
    });
  appRequests.set(conversationId, task);
  return task;
}

/** Loads the session list (open first, recent closed ones) for a conversation. */
export async function loadSessions(
  conversationId: number,
  force = false,
): Promise<GameSessionView[]> {
  if (!force) {
    const cached = sessionsByConversation[conversationId];
    if (cached !== undefined) return cached;
    const inFlight = sessionListRequests.get(conversationId);
    if (inFlight !== undefined) return inFlight;
  }
  const token = (sessionListTokens.get(conversationId) ?? 0) + 1;
  sessionListTokens.set(conversationId, token);
  const task = api
    .listMiniAppSessions(conversationId)
    .then((sessions) => {
      if (sessionListTokens.get(conversationId) === token) {
        sessionsByConversation[conversationId] = sessions;
      }
      return sessions;
    })
    .finally(() => {
      if (sessionListRequests.get(conversationId) === task) {
        sessionListRequests.delete(conversationId);
      }
    });
  sessionListRequests.set(conversationId, task);
  return task;
}

/** Best-effort refresh used after mutations and WS frames. */
export function refreshSessions(conversationId: number): Promise<GameSessionView[]> {
  return loadSessions(conversationId, true).catch(
    () => sessionsByConversation[conversationId] ?? [],
  );
}

export async function loadConversationMiniApps(
  conversationId: number,
  force = false,
): Promise<void> {
  await Promise.allSettled([
    ensureApps(conversationId, force),
    loadSessions(conversationId, force),
  ]);
}

export function openSessionPanel(
  sessionId: number,
  conversationId: number,
  appId: string,
): void {
  activePanel.value = { sessionId, conversationId, appId };
}

export function closeActivePanel(): void {
  activePanel.value = null;
}

/** Starts a session and opens its panel; the opener joins automatically server-side. */
export async function launchMiniApp(
  appId: string,
  conversationId: number,
  input?: Record<string, unknown>,
): Promise<GameSessionView> {
  const session = await api.openMiniAppSession(appId, conversationId, input);
  activePanel.value = {
    sessionId: session.id,
    conversationId: session.conversationId,
    appId: session.appId || appId,
  };
  void refreshSessions(conversationId);
  return session;
}

function replaceSessionInList(session: GameSessionView): void {
  const list = sessionsByConversation[session.conversationId];
  if (list === undefined) return;
  const index = list.findIndex((entry) => entry.id === session.id);
  if (index === -1) {
    sessionsByConversation[session.conversationId] = [session, ...list];
    return;
  }
  const next = [...list];
  next[index] = session;
  sessionsByConversation[session.conversationId] = next;
}

export async function joinSession(sessionId: number): Promise<GameSessionView> {
  const session = await api.joinMiniAppSession(sessionId);
  replaceSessionInList(session);
  void refreshSessions(session.conversationId);
  notifySessionChanged(session.id);
  return session;
}

/** Registered by the open panel; called when the session may have changed. */
export function subscribeSessionChanged(
  sessionId: number,
  listener: () => void,
): () => void {
  let listeners = sessionListeners.get(sessionId);
  if (listeners === undefined) {
    listeners = new Set();
    sessionListeners.set(sessionId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = sessionListeners.get(sessionId);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) sessionListeners.delete(sessionId);
  };
}

export function notifySessionChanged(sessionId: number): void {
  const listeners = sessionListeners.get(sessionId);
  if (listeners === undefined) return;
  for (const listener of [...listeners]) listener();
}

/** WS `miniapp.session.updated`: refresh the strip and the open panel. */
export function handleMiniAppSessionUpdated(frame: MiniAppSessionFrame): void {
  if (sessionsByConversation[frame.conversationId] !== undefined) {
    void refreshSessions(frame.conversationId);
  }
  notifySessionChanged(frame.sessionId);
}

/** Drops every mini-app cache when the signed-in account changes. */
export function resetMiniAppsState(): void {
  for (const key of Object.keys(appsByConversation)) delete appsByConversation[Number(key)];
  for (const key of Object.keys(appsLoading)) delete appsLoading[Number(key)];
  for (const key of Object.keys(appsError)) delete appsError[Number(key)];
  for (const key of Object.keys(sessionsByConversation)) delete sessionsByConversation[Number(key)];
  appRequests.clear();
  sessionListRequests.clear();
  appTokens.clear();
  sessionListTokens.clear();
  sessionListeners.clear();
  activePanel.value = null;
}
