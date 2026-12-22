/**
 * Admin-console view types. The shared `ProviderStatus` / `FunctionSetting`
 * types live in `src/shared/types.ts`; these are the extra rows the console
 * lists, normalised from the admin endpoints so a missing optional field cannot
 * blank a screen.
 */
import type { GamePayout, GameSessionStatus, ProviderName } from "../../shared/types";

export interface AdminUser {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  isActive: boolean;
  lastSeenAt: number | null;
}

/** One invite, exactly as `GET /api/admin/invites` describes it. */
export interface AdminInvite {
  /** The first 12 hex characters of the code hash. */
  id: string;
  createdAt: number;
  expiresAt: number;
  usedByHandle: string | null;
  usedAt: number | null;
  revokedAt: number | null;
  targetedHandle: string | null;
}

export interface CreatedInvite {
  code: string | null;
  url: string;
  expiresAt: number;
}

export interface ResetLink {
  url: string;
  expiresAt: number;
}

export interface AdminAuditEntry {
  id: number | string | null;
  at: number | null;
  actor: string | null;
  action: string;
  target: string | null;
  ip: string | null;
}

export interface AdminLogEntry {
  at: number | null;
  level: string;
  message: string;
  /** The original line/object, shown verbatim if it has no known fields. */
  raw: string;
}

/** The three tools an agent configuration may enable. */
export type AgentTool = "read_conversation" | "search_conversation" | "web_search";

export interface AgentConfigView {
  provider: ProviderName;
  model: string;
  systemPrompt: string;
  contextLimit: number;
  tools: AgentTool[];
  maxToolCalls: number;
  timeoutMs: number;
  maxOutputTokens: number;
  isPublic: boolean;
  enabled: boolean;
  updatedAt: number | null;
}

/** One agent exactly as `GET /api/admin/agents` describes it. */
export interface AdminAgent {
  id: number;
  kind: "agent";
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  isActive: boolean;
  config: AgentConfigView;
}

/** What the create/edit dialog submits; handle is immutable after creation. */
export interface AgentDraft {
  handle: string;
  displayName: string;
  provider: ProviderName;
  model: string;
  systemPrompt: string;
  contextLimit: number;
  tools: AgentTool[];
  maxToolCalls: number;
  timeoutMs: number;
  maxOutputTokens: number;
  isPublic: boolean;
  enabled: boolean;
}

export type AgentRunStatus = "pending" | "running" | "done" | "failed";

/** `GET /api/admin/agent-runs` gives the console this view. */
export interface AgentRun {
  id: number;
  agent: { id: number; handle: string };
  conversation: { id: number; kind: string; name: string | null };
  status: AgentRunStatus;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

// --- mini-apps (FR-64…FR-74, D-66, D-67) -----------------------------------

/** One installed app row from `GET /api/admin/miniapps`. */
export interface AdminMiniApp {
  id: string;
  name: string;
  version: string;
  description: string | null;
  icon: string | null;
  builtin: boolean;
  enabled: boolean;
  maxStake: number;
  maxPayout: number;
  storageBytes: number;
  /** Empty means the app is allowed in every channel. */
  channelIds: number[];
  openSessions: number;
  installedAt: number | null;
  updatedAt: number | null;
}

/** One row from `GET /api/admin/miniapps/sessions` (`GameSessionView` + app). */
export interface AdminMiniAppSession {
  id: number;
  appId: string;
  appName: string;
  conversationId: number;
  ownerId: number;
  status: GameSessionStatus;
  pot: number;
  paid: number;
  minted: number;
  payouts: GamePayout[] | null;
  createdAt: number;
  settledAt: number | null;
}

/** A `kind: "channel"` conversation offered by the allow-list editor. */
export interface AdminChannel {
  id: number;
  name: string;
}
