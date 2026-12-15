/**
 * Agent identity and configuration (`FR-49`, `D-41`, `D-48`).
 *
 * An agent is a `users` row with `kind = 'agent'` plus one `agent_configs` row;
 * messages, mentions, FTS and reactions therefore keep a single author FK. The
 * account gets a random password hash nobody knows — there is no login path —
 * and is deactivated rather than deleted so authored history survives.
 *
 * Visibility (`D-48`) is public-or-granted: the directory and the profile route
 * consult `agent_configs.is_public` and `agent_access`. Every function here is
 * behind the admin routes; the route guard is `requireAdmin`.
 */
import { randomBytes } from "node:crypto";
import type { ProviderName } from "../../shared/types.js";
import { hashPassword } from "../auth/password.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import type { Hub } from "../realtime/hub.js";
import {
  avatarUrl,
  displayNameProblem,
  handleProblem,
  isUniqueViolation,
  normalizeHandle,
} from "../users/service.js";

const DEFAULTS = {
  contextLimit: 20,
  tools: '["read_conversation"]',
  maxToolCalls: 2,
  timeoutMs: 60_000,
  maxOutputTokens: 800,
} as const;

export interface AgentConfigView {
  provider: ProviderName;
  model: string;
  systemPrompt: string;
  contextLimit: number;
  tools: string[];
  maxToolCalls: number;
  timeoutMs: number;
  maxOutputTokens: number;
  isPublic: boolean;
  enabled: boolean;
  updatedAt: number;
}

export interface AgentView {
  id: number;
  kind: "agent";
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  isActive: boolean;
  config: AgentConfigView;
}

export interface CreateAgentInput {
  handle: string;
  displayName?: string;
  avatarKey?: string | null;
  provider: ProviderName;
  model: string;
  systemPrompt: string;
  contextLimit?: number;
  tools?: string[];
  maxToolCalls?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
  isPublic?: boolean;
}

/** Identity and/or config; absent keys are left alone. Handle is immutable. */
export interface UpdateAgentInput {
  displayName?: string;
  avatarKey?: string | null;
  provider?: ProviderName;
  model?: string;
  systemPrompt?: string;
  contextLimit?: number;
  tools?: string[];
  maxToolCalls?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
  isPublic?: boolean;
  enabled?: boolean;
}

export interface AgentService {
  create(input: CreateAgentInput): Promise<AgentView>;
  /** Every agent, deactivated ones included, ordered by display name. */
  list(): AgentView[];
  update(agentId: number, patch: UpdateAgentInput): AgentView;
  /** Soft delete: `is_active = 0`, sessions revoked, sockets dropped. */
  deactivate(agentId: number): void;
}

export interface AgentServiceOptions {
  db: Db;
  hub: Hub;
  now?: () => number;
}

interface AgentRow {
  id: number;
  handle: string;
  display_name: string;
  avatar_key: string | null;
  is_active: number;
  provider: ProviderName;
  model: string;
  system_prompt: string;
  context_limit: number;
  tools: string;
  max_tool_calls: number;
  timeout_ms: number;
  max_output_tokens: number;
  is_public: number;
  enabled: number;
  updated_at: number;
}

function notFound(): AppError {
  return new AppError("not_found", "No such agent.", 404);
}

function cleanAvatarKey(key: string | null | undefined): string | null {
  if (key === undefined || key === null) return null;
  if (key.length < 1 || key.length > 200 || key.includes("..") || /[\u0000-\u001f]/.test(key)) {
    throw new AppError("validation", "Invalid avatar key", 400);
  }
  return key;
}

/** `tools` is JSON text in the row; malformed data degrades to an empty list. */
function parseTools(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function toView(row: AgentRow): AgentView {
  return {
    id: row.id,
    kind: "agent",
    handle: row.handle,
    displayName: row.display_name,
    avatarUrl: row.avatar_key === null ? null : avatarUrl(row.id),
    isActive: row.is_active === 1,
    config: {
      provider: row.provider,
      model: row.model,
      systemPrompt: row.system_prompt,
      contextLimit: row.context_limit,
      tools: parseTools(row.tools),
      maxToolCalls: row.max_tool_calls,
      timeoutMs: row.timeout_ms,
      maxOutputTokens: row.max_output_tokens,
      isPublic: row.is_public === 1,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    },
  };
}

const AGENT_SELECT = `SELECT u.id, u.handle, u.display_name, u.avatar_key, u.is_active,
       c.provider, c.model, c.system_prompt, c.context_limit, c.tools,
       c.max_tool_calls, c.timeout_ms, c.max_output_tokens, c.is_public,
       c.enabled, c.updated_at
  FROM users u
  JOIN agent_configs c ON c.user_id = u.id
 WHERE u.kind = 'agent'`;

export function createAgentService(options: AgentServiceOptions): AgentService {
  const { db, hub } = options;
  const clock = options.now ?? Date.now;

  function agentView(agentId: number): AgentView {
    const row = db.get<AgentRow>(`${AGENT_SELECT} AND u.id = ?`, agentId);
    if (row === undefined) throw notFound();
    return toView(row);
  }

  return {
    async create(input: CreateAgentInput): Promise<AgentView> {
      const handle = normalizeHandle(input.handle);
      const handleIssue = handleProblem(handle);
      if (handleIssue !== null) throw new AppError("invalid_handle", handleIssue, 400);
      const displayName = (input.displayName ?? handle).trim();
      const nameIssue = displayNameProblem(displayName);
      if (nameIssue !== null) {
        throw new AppError("invalid_display_name", nameIssue, 400);
      }
      const avatarKey = cleanAvatarKey(input.avatarKey);
      if (input.model.trim() === "" || input.systemPrompt.trim() === "") {
        throw new AppError("validation", "A model and system prompt are required.", 400);
      }

      // A valid argon2 hash of a secret nobody holds: login can never succeed
      // and a malformed-hash crash is impossible (`D-41`).
      const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
      const createdAt = clock();
      const tools = JSON.stringify(input.tools ?? ["read_conversation"]);

      let id: number;
      try {
        id = db.transaction(() => {
          const inserted = db.run(
            `INSERT INTO users
               (handle, display_name, password_hash, avatar_key, kind, is_admin, is_active, created_at)
             VALUES (?, ?, ?, ?, 'agent', 0, 1, ?)`,
            handle,
            displayName,
            passwordHash,
            avatarKey,
            createdAt,
          );
          const userId = Number(inserted.lastInsertRowid);
          db.run(
            `INSERT INTO agent_configs
               (user_id, provider, model, system_prompt, context_limit, tools,
                max_tool_calls, timeout_ms, max_output_tokens, is_public, enabled, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            userId,
            input.provider,
            input.model.trim(),
            input.systemPrompt,
            input.contextLimit ?? DEFAULTS.contextLimit,
            tools,
            input.maxToolCalls ?? DEFAULTS.maxToolCalls,
            input.timeoutMs ?? DEFAULTS.timeoutMs,
            input.maxOutputTokens ?? DEFAULTS.maxOutputTokens,
            input.isPublic === false ? 0 : 1,
            createdAt,
          );
          return userId;
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError("handle_taken", `@${handle} is already taken.`, 409);
        }
        throw error;
      }
      return agentView(id);
    },

    list(): AgentView[] {
      return db
        .all<AgentRow>(
          `${AGENT_SELECT}
            ORDER BY u.display_name COLLATE NOCASE, u.id`,
        )
        .map(toView);
    },

    update(agentId: number, patch: UpdateAgentInput): AgentView {
      const existing = db.get<{ kind: string }>(`SELECT kind FROM users WHERE id = ?`, agentId);
      if (existing === undefined || existing.kind !== "agent") throw notFound();

      const userSets: string[] = [];
      const userParams: (string | number | null)[] = [];
      if (patch.displayName !== undefined) {
        const displayName = patch.displayName.trim();
        const issue = displayNameProblem(displayName);
        if (issue !== null) throw new AppError("invalid_display_name", issue, 400);
        userSets.push("display_name = ?");
        userParams.push(displayName);
      }
      if (patch.avatarKey !== undefined) {
        userSets.push("avatar_key = ?");
        userParams.push(cleanAvatarKey(patch.avatarKey));
      }

      const configSets: string[] = [];
      const configParams: (string | number)[] = [];
      if (patch.provider !== undefined) {
        configSets.push("provider = ?");
        configParams.push(patch.provider);
      }
      if (patch.model !== undefined) {
        if (patch.model.trim() === "") throw new AppError("validation", "A model is required.", 400);
        configSets.push("model = ?");
        configParams.push(patch.model.trim());
      }
      if (patch.systemPrompt !== undefined) {
        if (patch.systemPrompt.trim() === "") {
          throw new AppError("validation", "A system prompt is required.", 400);
        }
        configSets.push("system_prompt = ?");
        configParams.push(patch.systemPrompt);
      }
      if (patch.contextLimit !== undefined) {
        configSets.push("context_limit = ?");
        configParams.push(patch.contextLimit);
      }
      if (patch.tools !== undefined) {
        configSets.push("tools = ?");
        configParams.push(JSON.stringify(patch.tools));
      }
      if (patch.maxToolCalls !== undefined) {
        configSets.push("max_tool_calls = ?");
        configParams.push(patch.maxToolCalls);
      }
      if (patch.timeoutMs !== undefined) {
        configSets.push("timeout_ms = ?");
        configParams.push(patch.timeoutMs);
      }
      if (patch.maxOutputTokens !== undefined) {
        configSets.push("max_output_tokens = ?");
        configParams.push(patch.maxOutputTokens);
      }
      if (patch.isPublic !== undefined) {
        configSets.push("is_public = ?");
        configParams.push(patch.isPublic ? 1 : 0);
      }
      if (patch.enabled !== undefined) {
        configSets.push("enabled = ?");
        configParams.push(patch.enabled ? 1 : 0);
      }

      db.transaction(() => {
        if (userSets.length > 0) {
          db.run(`UPDATE users SET ${userSets.join(", ")} WHERE id = ?`, ...userParams, agentId);
        }
        db.run(
          `UPDATE agent_configs SET ${[...configSets, "updated_at = ?"].join(", ")}
            WHERE user_id = ?`,
          ...configParams,
          clock(),
          agentId,
        );
      });
      return agentView(agentId);
    },

    deactivate(agentId: number): void {
      const result = db.run(
        `UPDATE users SET is_active = 0 WHERE id = ? AND kind = 'agent'`,
        agentId,
      );
      if (result.changes === 0) throw notFound();
      db.run(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
        clock(),
        agentId,
      );
      hub.dropUser(agentId);
    },
  };
}
