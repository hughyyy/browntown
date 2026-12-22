/**
 * The admin console's provider and function API (`FR-52a`, `D-44`, `D-50`).
 * Tokens are write-only: the server returns only `{configured, updatedAt,
 * last4}`, and this module never asks for or keeps the plaintext after saving.
 */
import type {
  ActionDefinition,
  ActionParameterSpec,
  FunctionName,
  FunctionSetting,
  GamePayout,
  GameSessionStatus,
  ProviderName,
  ProviderStatus,
} from "../../shared/types";
import { ApiError, request } from "../api";
import type {
  AdminAgent,
  AdminAuditEntry,
  AdminChannel,
  AdminInvite,
  AdminLogEntry,
  AdminMiniApp,
  AdminMiniAppSession,
  AdminUser,
  AgentDraft,
  AgentRun,
  AgentRunStatus,
  AgentTool,
  CreatedInvite,
  ResetLink,
} from "./types";

export const PROVIDER_ORDER: readonly ProviderName[] = [
  "klipy",
  "xai",
  "openrouter",
  "huggingface",
  "scrappey",
];

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  klipy: "Klipy",
  xai: "xAI",
  openrouter: "OpenRouter",
  huggingface: "Hugging Face",
  scrappey: "Scrappey",
};

export const FUNCTION_ORDER: readonly FunctionName[] = [
  "transcription",
  "agents",
  "tts",
  "gifs",
  "web_search",
];

export const FUNCTION_LABELS: Record<
  FunctionName,
  { name: string; description: string }
> = {
  transcription: {
    name: "Transcription",
    description: "Voice notes and their transcripts.",
  },
  agents: {
    name: "Agents",
    description: "Agent replies and tool calls.",
  },
  tts: {
    name: "Read aloud",
    description: "Spoken playback of text messages.",
  },
  gifs: {
    name: "GIFs",
    description: "GIF search in the composer.",
  },
  web_search: {
    name: "Web search",
    description: "The web-search tool available to agents.",
  },
};

/** `local` is legal only where the box can run the function itself. */
export const LOCAL_FUNCTIONS: readonly FunctionName[] = ["transcription", "tts"];

export const FUNCTION_DEFAULTS: Record<FunctionName, FunctionSetting> = {
  transcription: { function: "transcription", provider: "local", model: "small", voice: null },
  agents: { function: "agents", provider: "xai", model: null, voice: null },
  tts: { function: "tts", provider: "local", model: null, voice: null },
  gifs: { function: "gifs", provider: "klipy", model: null, voice: null },
  web_search: { function: "web_search", provider: "scrappey", model: null, voice: null },
};

export type FunctionProvider = ProviderName | "local";

export function isProviderName(value: unknown): value is ProviderName {
  return typeof value === "string" && (PROVIDER_ORDER as readonly string[]).includes(value);
}

export function isFunctionName(value: unknown): value is FunctionName {
  return typeof value === "string" && (FUNCTION_ORDER as readonly string[]).includes(value);
}

export function isFunctionProvider(value: unknown): value is FunctionProvider {
  return value === "local" || isProviderName(value);
}

/** The choices offered for a function; the stored value is always included. */
export function providerOptions(
  fn: FunctionName,
  current?: FunctionProvider,
): FunctionProvider[] {
  const options: FunctionProvider[] = [...PROVIDER_ORDER];
  if (LOCAL_FUNCTIONS.includes(fn)) options.push("local");
  if (current !== undefined && !options.includes(current)) options.push(current);
  return options;
}

export function providerLabel(provider: FunctionProvider): string {
  return provider === "local" ? "Local (this box)" : PROVIDER_LABELS[provider];
}

function toProviderStatus(value: unknown): ProviderStatus | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Partial<ProviderStatus>;
  if (!isProviderName(row.provider)) return null;
  return {
    provider: row.provider,
    configured: row.configured === true,
    updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : null,
    last4: typeof row.last4 === "string" ? row.last4 : null,
  };
}

function toFunctionSetting(value: unknown): FunctionSetting | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Partial<FunctionSetting>;
  if (!isFunctionName(row.function) || !isFunctionProvider(row.provider)) return null;
  return {
    function: row.function,
    provider: row.provider,
    model: typeof row.model === "string" ? row.model : null,
    voice: typeof row.voice === "string" ? row.voice : null,
  };
}

function listFrom<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === "object" && raw !== null) {
    const value = (raw as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

export async function listProviders(): Promise<ProviderStatus[]> {
  const raw = await request<unknown>("/api/admin/providers");
  const byName = new Map<ProviderName, ProviderStatus>();
  for (const value of listFrom<unknown>(raw, "providers")) {
    const parsed = toProviderStatus(value);
    if (parsed !== null) byName.set(parsed.provider, parsed);
  }
  return PROVIDER_ORDER.map(
    (provider) =>
      byName.get(provider) ?? { provider, configured: false, updatedAt: null, last4: null },
  );
}

export async function setProviderToken(
  provider: ProviderName,
  token: string,
): Promise<ProviderStatus> {
  const raw = await request<unknown>(`/api/admin/providers/${encodeURIComponent(provider)}`, {
    method: "PUT",
    json: { token },
  });
  return (
    toProviderStatus(raw) ?? {
      provider,
      configured: true,
      updatedAt: Date.now(),
      last4: token.trim().length >= 8 ? token.trim().slice(-4) : null,
    }
  );
}

export async function removeProviderToken(provider: ProviderName): Promise<void> {
  await request<unknown>(`/api/admin/providers/${encodeURIComponent(provider)}`, {
    method: "DELETE",
  });
}

export async function listFunctions(): Promise<FunctionSetting[]> {
  const raw = await request<unknown>("/api/admin/functions");
  const byName = new Map<FunctionName, FunctionSetting>();
  for (const value of listFrom<unknown>(raw, "functions")) {
    const parsed = toFunctionSetting(value);
    if (parsed !== null) byName.set(parsed.function, parsed);
  }
  return FUNCTION_ORDER.map((fn) => byName.get(fn) ?? FUNCTION_DEFAULTS[fn]);
}

export async function setFunction(setting: FunctionSetting): Promise<FunctionSetting> {
  const raw = await request<unknown>(
    `/api/admin/functions/${encodeURIComponent(setting.function)}`,
    {
      method: "PUT",
      json: {
        provider: setting.provider,
        model: setting.model,
        voice: setting.voice,
      },
    },
  );
  return toFunctionSetting(raw) ?? setting;
}

/** One sentence for the console, with the encryption-key failure named. */
export function adminErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === "token_encryption_unavailable") {
      return "Token storage is unavailable: the server has no encryption key configured (TOKEN_ENC_KEY).";
    }
    if (cause.status === 403) return "Only a site admin can use this console.";
    return cause.message !== "" ? cause.message : `Request failed (${cause.status}).`;
  }
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return "The admin request failed.";
}

export function formatUpdatedAt(epochMs: number | null): string {
  if (epochMs === null) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(epochMs);
}


// --- users, invites, audit, logs, export ---------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The largest instant `Intl.DateTimeFormat` accepts (ECMAScript time range). */
const MAX_TIME = 8_640_000_000_000_000;

function validTime(value: number): number | null {
  return Number.isFinite(value) && Math.abs(value) <= MAX_TIME ? value : null;
}

function asTime(value: unknown): number | null {
  if (typeof value === "number") return validTime(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return validTime(parsed);
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return validTime(numeric);
  }
  return null;
}

function asLabel(value: unknown): string | null {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return String(value);
  const record = asRecord(value);
  if (record === null) return null;
  return asString(record.handle) ?? asString(record.displayName) ?? asString(record.name);
}

function unwrapList(raw: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  if (record === null) return [];
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function toAdminUser(value: unknown): AdminUser | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const nested = asRecord(outer.user);
  const row = nested === null ? outer : { ...outer, ...nested };
  const id = asNumber(row.id);
  const handle = asString(row.handle);
  if (id === null || handle === null) return null;
  return {
    id,
    handle,
    displayName: asString(row.displayName) ?? handle,
    avatarUrl: asString(row.avatarUrl),
    isAdmin: row.isAdmin === true || row.role === "admin",
    isActive:
      typeof row.isActive === "boolean"
        ? row.isActive
        : typeof row.active === "boolean"
          ? row.active
          : true,
    lastSeenAt: asTime(row.lastSeenAt ?? row.lastSeen ?? null),
  };
}

function toInvite(value: unknown): AdminInvite | null {
  const row = asRecord(value);
  if (row === null) return null;
  const id = asString(row.id);
  const createdAt = asTime(row.createdAt);
  const expiresAt = asTime(row.expiresAt);
  if (id === null || createdAt === null || expiresAt === null) return null;
  return {
    id,
    createdAt,
    expiresAt,
    usedByHandle: asString(row.usedByHandle),
    usedAt: asTime(row.usedAt),
    revokedAt: asTime(row.revokedAt),
    targetedHandle: asString(row.targetedHandle),
  };
}

function toCreatedInvite(value: unknown): CreatedInvite | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const inner = asRecord(outer.invite) ?? outer;
  const url = asString(inner.url);
  const expiresAt = asTime(inner.expiresAt);
  if (url === null || expiresAt === null) return null;
  return { code: asString(inner.code), url, expiresAt };
}

function toResetLink(value: unknown): ResetLink | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const inner = asRecord(outer.resetLink) ?? asRecord(outer.link) ?? outer;
  const url = asString(inner.url);
  const expiresAt = asTime(inner.expiresAt);
  if (url === null || expiresAt === null) return null;
  return { url, expiresAt };
}

function toAudit(value: unknown): AdminAuditEntry | null {
  const row = asRecord(value);
  if (row === null) return null;
  const rawId = row.id;
  const id = typeof rawId === "number" || typeof rawId === "string" ? rawId : null;
  return {
    id,
    at: asTime(row.at ?? row.time ?? row.createdAt ?? row.created_at),
    actor:
      asLabel(row.actor) ??
      asLabel(row.actorHandle) ??
      asLabel(row.actor_handle) ??
      asLabel(row.user),
    action: asString(row.action) ?? asString(row.kind) ?? "event",
    target:
      asLabel(row.target) ??
      asLabel(row.targetHandle) ??
      asLabel(row.target_handle) ??
      asLabel(row.targetId),
    ip: asString(row.ip) ?? asString(row.ipAddress) ?? asString(row.ip_address),
  };
}

const PINO_LEVELS: Record<number, string> = {
  10: "trace",
  20: "debug",
  30: "info",
  40: "warn",
  50: "error",
  60: "fatal",
};

function logLevel(value: unknown): string {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (Number.isFinite(numeric) && PINO_LEVELS[numeric] !== undefined) return PINO_LEVELS[numeric];
  const named = (
    asString(value) ??
    asString((value as { levelname?: unknown } | null)?.levelname) ??
    "info"
  ).toLowerCase();
  return named === "warning" ? "warn" : named;
}

function toLog(value: unknown): AdminLogEntry {
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  let record = asRecord(value);
  if (record === null && typeof value === "string") {
    try {
      record = asRecord(JSON.parse(value));
    } catch {
      record = null;
    }
  }
  if (record === null) {
    return { at: null, level: "info", message: raw, raw };
  }
  const level = logLevel(record.level ?? record.levelname ?? record.severity);
  return {
    at: asTime(record.at ?? record.time ?? record.createdAt ?? record.timestamp),
    level,
    message:
      asString(record.message) ??
      asString(record.msg) ??
      asString(record.text) ??
      raw,
    raw,
  };
}

export async function listAdminUsers(query: string, limit = 50): Promise<AdminUser[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query.trim() !== "") params.set("q", query.trim());
  const raw = await request<unknown>(`/api/admin/users?${params.toString()}`);
  return unwrapList(raw, ["users"])
    .map(toAdminUser)
    .filter((user): user is AdminUser => user !== null);
}

export async function patchAdminUser(
  id: number,
  patch: { isAdmin?: boolean; isActive?: boolean },
): Promise<void> {
  await request<unknown>(`/api/admin/users/${id}`, { method: "PATCH", json: patch });
}

export async function createResetLink(id: number): Promise<ResetLink> {
  const raw = await request<unknown>(`/api/admin/users/${id}/reset-link`, { method: "POST" });
  const link = toResetLink(raw);
  if (link === null) throw new Error("The server's reset link was incomplete.");
  return link;
}

export async function listAdminInvites(): Promise<AdminInvite[]> {
  const raw = await request<unknown>("/api/admin/invites");
  return unwrapList(raw, ["invites"])
    .map(toInvite)
    .filter((invite): invite is AdminInvite => invite !== null)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function createInvite(): Promise<CreatedInvite> {
  const raw = await request<unknown>("/api/invites", { method: "POST" });
  const invite = toCreatedInvite(raw);
  if (invite === null) throw new Error("The server's invite was incomplete.");
  return invite;
}

export async function revokeInvite(id: string): Promise<void> {
  await request<unknown>(`/api/admin/invites/${id}`, { method: "DELETE" });
}

export async function listAudit(
  limit = 50,
  before?: number | null,
): Promise<AdminAuditEntry[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before !== undefined && before !== null && String(before) !== "") {
    params.set("before", String(before));
  }
  const raw = await request<unknown>(`/api/admin/audit?${params.toString()}`);
  return unwrapList(raw, ["entries", "events", "audit"])
    .map(toAudit)
    .filter((entry): entry is AdminAuditEntry => entry !== null);
}

export async function listLogs(limit = 500): Promise<AdminLogEntry[]> {
  const raw = await request<unknown>(`/api/admin/logs?limit=${limit}`);
  return unwrapList(raw, ["logs", "lines"]).map(toLog);
}

export async function exportAdminData(): Promise<unknown> {
  return request<unknown>("/api/admin/export");
}

// --- agents ---------------------------------------------------------------

const AGENT_TOOL_VALUES: readonly AgentTool[] = [
  "read_conversation",
  "search_conversation",
  "web_search",
];

const AGENT_RUN_STATUSES: readonly AgentRunStatus[] = ["pending", "running", "done", "failed"];

function isAgentTool(value: unknown): value is AgentTool {
  return typeof value === "string" && (AGENT_TOOL_VALUES as readonly string[]).includes(value);
}

function isAgentRunStatus(value: unknown): value is AgentRunStatus {
  return typeof value === "string" && (AGENT_RUN_STATUSES as readonly string[]).includes(value);
}

function toAdminAgent(value: unknown): AdminAgent | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const row = asRecord(outer.agent) ?? outer;
  const config = asRecord(row.config);
  const id = asNumber(row.id);
  const handle = asString(row.handle);
  if (id === null || handle === null || config === null) return null;
  if (!isProviderName(config.provider)) return null;
  const tools = Array.isArray(config.tools) ? config.tools.filter(isAgentTool) : [];
  return {
    id,
    kind: "agent",
    handle,
    displayName: asString(row.displayName) ?? handle,
    avatarUrl: asString(row.avatarUrl),
    isActive: typeof row.isActive === "boolean" ? row.isActive : true,
    config: {
      provider: config.provider,
      model: asString(config.model) ?? "",
      systemPrompt: asString(config.systemPrompt) ?? "",
      contextLimit: asNumber(config.contextLimit) ?? 20,
      tools,
      maxToolCalls: asNumber(config.maxToolCalls) ?? 2,
      timeoutMs: asNumber(config.timeoutMs) ?? 60_000,
      maxOutputTokens: asNumber(config.maxOutputTokens) ?? 800,
      isPublic: config.isPublic !== false,
      enabled: config.enabled !== false,
      updatedAt: asTime(config.updatedAt),
    },
  };
}

function toAgentRun(value: unknown): AgentRun | null {
  const row = asRecord(value);
  if (row === null) return null;
  const agent = asRecord(row.agent);
  const conversation = asRecord(row.conversation);
  const id = asNumber(row.id);
  const agentId = asNumber(agent?.id);
  const agentHandle = asString(agent?.handle);
  const conversationId = asNumber(conversation?.id);
  if (id === null || agentId === null || agentHandle === null || conversationId === null) {
    return null;
  }
  if (!isAgentRunStatus(row.status)) return null;
  return {
    id,
    agent: { id: agentId, handle: agentHandle },
    conversation: {
      id: conversationId,
      kind: asString(conversation?.kind) ?? "group",
      name: asString(conversation?.name),
    },
    status: row.status,
    toolCalls: asNumber(row.toolCalls ?? row.tool_calls) ?? 0,
    inputTokens: asNumber(row.inputTokens ?? row.input_tokens) ?? 0,
    outputTokens: asNumber(row.outputTokens ?? row.output_tokens) ?? 0,
    costMicros: asNumber(row.costMicros ?? row.cost_micros) ?? 0,
    error: asString(row.error),
    startedAt: asTime(row.startedAt ?? row.started_at) ?? 0,
    finishedAt: asTime(row.finishedAt ?? row.finished_at),
  };
}

export async function listAdminAgents(): Promise<AdminAgent[]> {
  const raw = await request<unknown>("/api/admin/agents");
  return unwrapList(raw, ["agents"])
    .map(toAdminAgent)
    .filter((agent): agent is AdminAgent => agent !== null);
}

export async function createAdminAgent(
  draft: Omit<AgentDraft, "enabled">,
): Promise<AdminAgent> {
  const raw = await request<unknown>("/api/admin/agents", { method: "POST", json: draft });
  const outer = asRecord(raw);
  const agent = toAdminAgent(outer?.agent ?? raw);
  if (agent === null) throw new Error("The server's agent response was incomplete.");
  return agent;
}

export async function updateAdminAgent(
  id: number,
  draft: Omit<AgentDraft, "handle">,
): Promise<AdminAgent> {
  const raw = await request<unknown>(`/api/admin/agents/${id}`, { method: "PATCH", json: draft });
  const outer = asRecord(raw);
  const agent = toAdminAgent(outer?.agent ?? raw);
  if (agent === null) throw new Error("The server's agent response was incomplete.");
  return agent;
}

export async function deactivateAdminAgent(id: number): Promise<void> {
  await request<unknown>(`/api/admin/agents/${id}`, { method: "DELETE" });
}

export async function listAgentRuns(limit = 25): Promise<AgentRun[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  const raw = await request<unknown>(`/api/admin/agent-runs?${params.toString()}`);
  return unwrapList(raw, ["runs", "agentRuns"])
    .map(toAgentRun)
    .filter((run): run is AgentRun => run !== null);
}

// --- governance settings ---------------------------------------------------

function toGovernanceSettings(raw: unknown): Record<string, number> {
  const outer = asRecord(raw);
  const source = asRecord(outer?.settings ?? raw);
  if (source === null) {
    throw new Error("The server's governance settings response was incomplete.");
  }
  const settings: Record<string, number> = {};
  for (const [key, value] of Object.entries(source)) {
    const amount = asNumber(value);
    if (amount !== null) settings[key] = amount;
  }
  return settings;
}

export async function getGovernanceSettings(): Promise<Record<string, number>> {
  const raw = await request<unknown>("/api/admin/governance/settings");
  return toGovernanceSettings(raw);
}

export async function updateGovernanceSetting(
  key: string,
  value: number,
): Promise<Record<string, number>> {
  const raw = await request<unknown>("/api/admin/governance/settings", {
    method: "PATCH",
    json: { key, value },
  });
  return toGovernanceSettings(raw);
}

// --- action catalogue (`FR-59`, `FR-60`) -----------------------------------

const ACTION_PARAMETER_TYPES: readonly ActionParameterSpec["type"][] = [
  "user",
  "conversation",
  "text",
  "number",
  "media",
  "voice",
];

function toParameterSpec(value: unknown): ActionParameterSpec | null {
  const row = asRecord(value);
  if (row === null) return null;
  const name = asString(row.name);
  const type = asString(row.type);
  if (name === null || type === null) return null;
  if (!(ACTION_PARAMETER_TYPES as readonly string[]).includes(type)) return null;
  const spec: ActionParameterSpec = {
    name,
    type: type as ActionParameterSpec["type"],
  };
  const max = asNumber(row.max);
  if (max !== null) spec.max = max;
  if (Object.prototype.hasOwnProperty.call(row, "default")) spec.default = row.default;
  const kind = asString(row.kind);
  if (kind !== null) spec.kind = kind;
  return spec;
}

function toActionDefinition(value: unknown): ActionDefinition | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const row = asRecord(outer.action) ?? outer;
  const id = asNumber(row.id);
  const kind = asString(row.kind);
  const label = asString(row.label);
  const defaultCost = asNumber(row.defaultCost);
  if (id === null || kind === null || label === null || defaultCost === null) return null;
  if (typeof row.enabled !== "boolean") return null;
  const parameters = Array.isArray(row.parameters)
    ? row.parameters
        .map(toParameterSpec)
        .filter((spec): spec is ActionParameterSpec => spec !== null)
    : [];
  return {
    id,
    kind,
    label,
    description: asString(row.description),
    parameters,
    defaultCost,
    enabled: row.enabled,
  };
}

export async function listAdminActions(): Promise<ActionDefinition[]> {
  const raw = await request<unknown>("/api/admin/actions");
  return unwrapList(raw, ["actions"])
    .map(toActionDefinition)
    .filter((action): action is ActionDefinition => action !== null);
}

export interface AdminActionPatch {
  label?: string;
  description?: string | null;
  defaultCost?: number;
  enabled?: boolean;
}

export async function updateAdminAction(
  id: number,
  patch: AdminActionPatch,
): Promise<ActionDefinition> {
  const raw = await request<unknown>(`/api/admin/actions/${id}`, {
    method: "PATCH",
    json: patch,
  });
  const action = toActionDefinition(raw);
  if (action === null) throw new Error("The server's action response was incomplete.");
  return action;
}

// --- mini-apps (FR-64…FR-74, D-66, D-67) -----------------------------------

const GAME_SESSION_STATUSES: readonly GameSessionStatus[] = [
  "open",
  "settled",
  "cancelled",
  "abandoned",
];

function isGameSessionStatus(value: unknown): value is GameSessionStatus {
  return (
    typeof value === "string" &&
    (GAME_SESSION_STATUSES as readonly string[]).includes(value)
  );
}

function parseJsonMaybe(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const first = trimmed[0];
  if (first !== "[" && first !== "{") return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function toChannelIds(value: unknown): number[] {
  const parsed = parseJsonMaybe(value);
  if (!Array.isArray(parsed)) return [];
  const ids: number[] = [];
  for (const entry of parsed) {
    if (typeof entry === "number" && Number.isFinite(entry)) {
      ids.push(entry);
      continue;
    }
    const row = asRecord(entry);
    const id = asNumber(
      row?.id ?? row?.conversationId ?? row?.conversation_id ?? row?.channelId,
    );
    if (id !== null) ids.push(id);
  }
  return [...new Set(ids)];
}

function toAdminMiniApp(value: unknown): AdminMiniApp | null {
  const outer = asRecord(value);
  if (outer === null) return null;
  const nested = asRecord(outer.app);
  const row = nested === null ? outer : { ...outer, ...nested };
  const id = asString(row.id);
  const name = asString(row.name);
  if (id === null || name === null) return null;
  const manifest = asRecord(row.manifest) ?? asRecord(parseJsonMaybe(row.manifest_json)) ?? null;
  const openRaw = row.openSessions ?? row.open_sessions ?? row.open_sessions_count;
  const openSessions = Array.isArray(openRaw)
    ? openRaw.length
    : (asNumber(openRaw) ?? 0);
  return {
    id,
    name,
    version: asString(row.version) ?? "0.0.0",
    description: asString(row.description),
    icon: asString(row.icon),
    builtin: (row.builtin ?? row.is_builtin) === true || (row.builtin ?? row.is_builtin) === 1,
    enabled: row.enabled === true || row.enabled === 1,
    maxStake: asNumber(row.maxStake ?? row.max_stake ?? manifest?.maxStake) ?? 0,
    maxPayout: asNumber(row.maxPayout ?? row.max_payout ?? manifest?.maxPayout) ?? 0,
    storageBytes:
      asNumber(row.storageBytes ?? row.storage_bytes ?? row.storageBytesUsed ?? row.storage) ??
      0,
    channelIds: toChannelIds(row.channelIds ?? row.channel_ids ?? row.channels),
    openSessions,
    installedAt: asTime(row.installedAt ?? row.installed_at),
    updatedAt: asTime(row.updatedAt ?? row.updated_at),
  };
}

function toPayouts(value: unknown): GamePayout[] | null {
  const parsed = parseJsonMaybe(value);
  if (!Array.isArray(parsed)) return null;
  const payouts: GamePayout[] = [];
  for (const entry of parsed) {
    const row = asRecord(entry);
    const userId = asNumber(row?.userId ?? row?.user_id);
    const amount = asNumber(row?.amount);
    if (userId !== null && amount !== null) payouts.push({ userId, amount });
  }
  return payouts;
}

function toAdminMiniAppSession(value: unknown): AdminMiniAppSession | null {
  const row = asRecord(value);
  if (row === null) return null;
  const id = asNumber(row.id);
  if (id === null) return null;
  const status = row.status;
  if (!isGameSessionStatus(status)) return null;
  const app = asRecord(row.app);
  const conversation = asRecord(row.conversation);
  const appId =
    asString(row.appId ?? row.app_id) ?? asString(app?.id) ?? asString(app?.appId) ?? "";
  const payouts = toPayouts(row.payouts ?? row.payoutsJson ?? row.payouts_json);
  const pot = asNumber(row.pot) ?? 0;
  const paidRaw = asNumber(row.paid);
  const paid =
    paidRaw ?? (payouts === null ? 0 : payouts.reduce((sum, payout) => sum + payout.amount, 0));
  const mintedRaw = asNumber(row.minted);
  return {
    id,
    appId,
    appName: asString(row.appName ?? row.app_name) ?? asString(app?.name) ?? appId,
    conversationId:
      asNumber(row.conversationId ?? row.conversation_id ?? conversation?.id) ?? 0,
    ownerId: asNumber(row.ownerId ?? row.owner_id) ?? 0,
    status,
    pot,
    paid,
    minted: mintedRaw ?? Math.max(0, paid - pot),
    payouts,
    createdAt: asTime(row.createdAt ?? row.created_at) ?? 0,
    settledAt: asTime(row.settledAt ?? row.settled_at),
  };
}

export async function listAdminMiniApps(): Promise<AdminMiniApp[]> {
  const raw = await request<unknown>("/api/admin/miniapps");
  return unwrapList(raw, ["apps", "miniapps"])
    .map(toAdminMiniApp)
    .filter((app): app is AdminMiniApp => app !== null);
}

/** Multipart upload; the field name is `file` (`docs/10-miniapps-build.md`). */
export async function installAdminMiniApp(file: File): Promise<void> {
  const form = new FormData();
  form.append("file", file, file.name);
  await request<unknown>("/api/admin/miniapps", { method: "POST", form });
}

export interface AdminMiniAppPatch {
  enabled?: boolean;
  /** Empty array clears the restriction (all channels). */
  channelIds?: number[];
}

export async function updateAdminMiniApp(
  id: string,
  patch: AdminMiniAppPatch,
): Promise<void> {
  await request<unknown>(`/api/admin/miniapps/${encodeURIComponent(id)}`, {
    method: "PATCH",
    json: patch,
  });
}

export async function deleteAdminMiniApp(id: string): Promise<void> {
  await request<unknown>(`/api/admin/miniapps/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function listAdminMiniAppSessions(limit = 50): Promise<AdminMiniAppSession[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  const raw = await request<unknown>(`/api/admin/miniapps/sessions?${params.toString()}`);
  return unwrapList(raw, ["sessions"])
    .map(toAdminMiniAppSession)
    .filter((session): session is AdminMiniAppSession => session !== null);
}

export async function cancelAdminMiniAppSession(id: number): Promise<void> {
  await request<unknown>(`/api/admin/miniapps/sessions/${id}/cancel`, {
    method: "POST",
    json: {},
  });
}

/** Channels offered by the per-app allow-list editor; groups and DMs are excluded. */
export async function listAdminChannels(): Promise<AdminChannel[]> {
  const raw = await request<unknown>("/api/admin/conversations");
  const channels: AdminChannel[] = [];
  for (const value of unwrapList(raw, ["conversations"])) {
    const row = asRecord(value);
    if (row === null) continue;
    const id = asNumber(row.id);
    const kind = asString(row.kind);
    if (id === null || kind !== "channel") continue;
    channels.push({ id, name: asString(row.name) ?? `Channel ${id}` });
  }
  return channels.sort(
    (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id,
  );
}
