/**
 * REST calls for mini-apps (`docs/09-miniapps.md` §6/§7/§14.3/§14.4).
 *
 * Shapes come from the shared wire types. Failures stay `ApiError` so the
 * host bridge can relay `{code, message}` to the app without losing the
 * server's machine code.
 */
import type {
  GamePayout,
  GameSessionView,
  MiniAppView,
  TokenBalanceView,
} from "../../shared/types";
import { request } from "../api";

export interface MiniAppActionInput {
  type: string;
  payload?: unknown;
}

function miniAppPath(appId: string): string {
  return `/api/miniapps/${encodeURIComponent(appId)}`;
}

function sessionPath(sessionId: number): string {
  return `/api/miniapps/sessions/${sessionId}`;
}

export async function listMiniApps(conversationId: number): Promise<MiniAppView[]> {
  const answer = await request<{ apps: MiniAppView[] }>(
    `/api/miniapps?conversationId=${conversationId}`,
  );
  return answer.apps;
}

export async function openMiniAppSession(
  appId: string,
  conversationId: number,
  input?: Record<string, unknown>,
): Promise<GameSessionView> {
  const json: { conversationId: number; input?: Record<string, unknown> } = {
    conversationId,
  };
  if (input !== undefined) json.input = input;
  const answer = await request<{ session: GameSessionView }>(
    `${miniAppPath(appId)}/sessions`,
    { method: "POST", json },
  );
  return answer.session;
}

export async function listMiniAppSessions(
  conversationId: number,
): Promise<GameSessionView[]> {
  const answer = await request<{ sessions: GameSessionView[] }>(
    `/api/miniapps/sessions?conversationId=${conversationId}`,
  );
  return answer.sessions;
}

export async function getMiniAppSession(sessionId: number): Promise<GameSessionView> {
  const answer = await request<{ session: GameSessionView }>(sessionPath(sessionId));
  return answer.session;
}

export async function joinMiniAppSession(sessionId: number): Promise<GameSessionView> {
  const answer = await request<{ session: GameSessionView }>(
    `${sessionPath(sessionId)}/join`,
    { method: "POST", json: {} },
  );
  return answer.session;
}

export async function stakeMiniAppSession(
  sessionId: number,
  amount: number,
): Promise<{ staked: number; balance: number; pot: number }> {
  return request<{ staked: number; balance: number; pot: number }>(
    `${sessionPath(sessionId)}/stake`,
    { method: "POST", json: { amount } },
  );
}

export async function setMiniAppState(
  sessionId: number,
  blob: unknown,
): Promise<{ version: number }> {
  return request<{ version: number }>(`${sessionPath(sessionId)}/state`, {
    method: "POST",
    json: { blob },
  });
}

export async function setMiniAppPrivateState(
  sessionId: number,
  blob: unknown,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`${sessionPath(sessionId)}/state/private`, {
    method: "POST",
    json: { blob },
  });
}

export async function appendMiniAppAction(
  sessionId: number,
  input: MiniAppActionInput,
): Promise<{ seq: number }> {
  const body: { type: string; payload?: unknown } = { type: input.type };
  if ("payload" in input) body.payload = input.payload;
  return request<{ seq: number }>(`${sessionPath(sessionId)}/actions`, {
    method: "POST",
    json: body,
  });
}

export async function settleMiniAppSession(
  sessionId: number,
  payouts: GamePayout[],
): Promise<GameSessionView> {
  const answer = await request<{ session: GameSessionView }>(
    `${sessionPath(sessionId)}/settle`,
    { method: "POST", json: { payouts } },
  );
  return answer.session;
}

export async function completeMiniAppSession(
  sessionId: number,
): Promise<GameSessionView> {
  const answer = await request<{ session: GameSessionView }>(
    `${sessionPath(sessionId)}/complete`,
    { method: "POST", json: {} },
  );
  return answer.session;
}

export async function getMiniAppStorage(
  appId: string,
  conversationId: number,
  key: string,
): Promise<{ value: unknown | null }> {
  const query = new URLSearchParams({
    conversationId: String(conversationId),
    key,
  });
  return request<{ value: unknown | null }>(`${miniAppPath(appId)}/storage?${query.toString()}`);
}

export async function setMiniAppStorage(
  appId: string,
  conversationId: number,
  key: string,
  value: unknown,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`${miniAppPath(appId)}/storage`, {
    method: "PUT",
    json: { conversationId, key, value },
  });
}

export async function getUserBalance(userId: number): Promise<TokenBalanceView> {
  return request<TokenBalanceView>(`/api/tokens/user/${userId}`);
}
