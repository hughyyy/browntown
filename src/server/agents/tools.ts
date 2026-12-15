/**
 * The three tools an agent may call (`FR-50`, `D-42`/`D-46`).
 *
 * `read_conversation` and `search_conversation` are pinned to the conversation
 * that invoked the agent: there is no conversation argument to abuse, both
 * services re-check the agent's membership, and the search filter is the same
 * conversation id. `web_search` goes through the Scrappey adapter with the
 * provider's stored token; the token never reaches the model.
 *
 * Unknown tool names in an agent's config are ignored when the schemas are
 * built, so a typo cannot widen the tool surface.
 */
import { z } from "zod";
import type { ProviderName } from "../../shared/types.js";
import type { Db } from "../db.js";
import type { MessageService } from "../messages/service.js";
import type { SearchService } from "../search/service.js";
import type { ChatToolSchema, FetchLike } from "./provider.js";

export type ToolName = "read_conversation" | "search_conversation" | "web_search";

export const TOOL_SCHEMAS: Record<ToolName, ChatToolSchema> = {
  read_conversation: {
    type: "function",
    function: {
      name: "read_conversation",
      description:
        "Read this conversation's history, newest page first. Omit beforeMessageId for the latest messages; pass it to page older.",
      parameters: {
        type: "object",
        properties: {
          beforeMessageId: {
            type: "integer",
            description: "Return messages older than this message id.",
          },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  search_conversation: {
    type: "function",
    function: {
      name: "search_conversation",
      description:
        "Keyword-search this conversation's text and voice transcripts. Only this conversation is searchable.",
      parameters: {
        type: "object",
        properties: {
          terms: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 8,
          },
        },
        required: ["terms"],
        additionalProperties: false,
      },
    },
  },
  web_search: {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the public web through the configured search provider.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
};

function isToolName(value: string): value is ToolName {
  return Object.hasOwn(TOOL_SCHEMAS, value);
}

/** Known, de-duplicated schemas for the configured names; others are ignored. */
export function toolSchemasFor(names: string[]): ChatToolSchema[] {
  const seen = new Set<string>();
  const schemas: ChatToolSchema[] = [];
  for (const name of names) {
    if (!isToolName(name) || seen.has(name)) continue;
    seen.add(name);
    schemas.push(TOOL_SCHEMAS[name]);
  }
  return schemas;
}

export interface ToolContext {
  db: Db;
  messages: MessageService;
  search: SearchService;
  agentId: number;
  conversationId: number;
  readToken(provider: ProviderName): string | null;
  fetch: FetchLike;
  signal: AbortSignal;
}

const readArgs = z.object({
  beforeMessageId: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
const searchArgs = z.object({
  terms: z.array(z.string().trim().min(1)).min(1).max(8),
});
const webArgs = z.object({
  query: z.string().trim().min(1).max(500),
});

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error("invalid_tool_arguments");
  }
}

/** Best-effort text from a Scrappey envelope; never throws on odd shapes. */
function scrappeyText(raw: unknown): string {
  if (typeof raw !== "object" || raw === null || !("solution" in raw)) return "";
  const solution = raw.solution;
  if (typeof solution === "string") return solution;
  if (typeof solution === "object" && solution !== null && "response" in solution) {
    const response = solution.response;
    return typeof response === "string" ? response : "";
  }
  return "";
}

/**
 * Executes one tool call and returns the content for the `tool` message. A
 * failed tool throws; the runner turns that into an error result and keeps the
 * run alive.
 */
export async function executeTool(
  name: string,
  rawArguments: string,
  ctx: ToolContext,
): Promise<string> {
  const args = readJson(rawArguments);
  switch (name) {
    case "read_conversation": {
      const parsed = readArgs.parse(args);
      const page = ctx.messages.page(ctx.agentId, ctx.conversationId, {
        before: parsed.beforeMessageId,
        limit: parsed.limit ?? 20,
      });
      const authorIds = [...new Set(page.messages.map((message) => message.authorId))];
      const handles = new Map<number, string>();
      if (authorIds.length > 0) {
        const ph = authorIds.map(() => "?").join(",");
        for (const row of ctx.db.all<{ id: number; handle: string }>(
          `SELECT id, handle FROM users WHERE id IN (${ph})`,
          ...authorIds,
        )) {
          handles.set(row.id, row.handle);
        }
      }
      return JSON.stringify({
        hasMore: page.hasMore,
        messages: [...page.messages].reverse().map((message) => ({
          id: message.id,
          author: handles.get(message.authorId) ?? String(message.authorId),
          fromAgent: message.authorId === ctx.agentId,
          createdAt: message.createdAt,
          body: message.body,
          transcripts: message.attachments
            .filter((attachment) => attachment.kind === "voice")
            .map((attachment) => attachment.transcription?.text)
            .filter((text): text is string => typeof text === "string" && text.length > 0),
        })),
      });
    }
    case "search_conversation": {
      const parsed = searchArgs.parse(args);
      const results = ctx.search.search(ctx.agentId, {
        q: parsed.terms.join(" "),
        conversationId: ctx.conversationId,
        limit: 20,
      });
      return JSON.stringify({ results });
    }
    case "web_search": {
      const parsed = webArgs.parse(args);
      const token = ctx.readToken("scrappey");
      if (token === null) throw new Error("web_search_unavailable");
      const response = await ctx.fetch(
        `https://publisher.scrappey.com/api/v1?key=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            cmd: "request.get",
            url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(parsed.query)}`,
          }),
          signal: ctx.signal,
        },
      );
      if (!response.ok) throw new Error(`web_search_http_${response.status}`);
      const text = scrappeyText(await response.json())
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 4000);
      return JSON.stringify({ query: parsed.query, result: text });
    }
    default:
      throw new Error("unknown_tool");
  }
}
