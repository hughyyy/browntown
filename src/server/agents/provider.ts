/**
 * OpenAI-compatible chat completions (`FR-50`, `D-43`).
 *
 * One adapter covers OpenRouter, xAI and the Hugging Face router; the token is
 * read (decrypted) per call and never leaves this module. The HTTP client is
 * injected so tests can script responses without a network.
 *
 * Usage accounting: a provider-reported `usage.cost` (USD) wins; otherwise a
 * small static price table converts tokens to micro-dollars; otherwise the cost
 * is 0 while tokens are still recorded. Cost never fails a run.
 */
import { z } from "zod";
import type { ProviderName } from "../../shared/types.js";

/** Injected HTTP client; `fetch` satisfies it. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type ChatMessage =
  | {
      role: "system" | "user" | "assistant";
      content: string;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatRequest {
  provider: ProviderName;
  model: string;
  messages: ChatMessage[];
  tools: ChatToolSchema[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface ChatResult {
  content: string | null;
  toolCalls: ChatToolCall[];
  inputTokens: number;
  outputTokens: number;
  /** Micro-dollars; 0 when no price is known. */
  costMicros: number;
}

export interface ChatProvider {
  complete(request: ChatRequest): Promise<ChatResult>;
}

const BASE_URLS: Partial<Record<ProviderName, string>> = {
  openrouter: "https://openrouter.ai/api/v1",
  xai: "https://api.x.ai/v1",
  huggingface: "https://router.huggingface.co/v1",
};

/** USD per 1M tokens; micro-dollars = tokens × this figure. */
const PRICE_PER_MILLION_USD: Record<string, { input: number; output: number }> = {
  "deepseek/deepseek-chat": { input: 0.27, output: 1.1 },
  "deepseek-ai/DeepSeek-V4.1-Flash-1017": { input: 0.2, output: 0.8 },
  "grok-2-latest": { input: 2, output: 10 },
};

const toolCallSchema = z.object({
  id: z.string(),
  type: z.string().optional(),
  function: z.object({ name: z.string(), arguments: z.string() }),
});

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z.array(toolCallSchema).optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .optional(),
});

export interface OpenAiProviderOptions {
  readToken(provider: ProviderName): string | null;
  fetch: FetchLike;
}

export function createOpenAiProvider(options: OpenAiProviderOptions): ChatProvider {
  return {
    async complete(request: ChatRequest): Promise<ChatResult> {
      const base = BASE_URLS[request.provider];
      if (base === undefined) throw new Error("provider_unsupported");
      const token = options.readToken(request.provider);
      if (token === null) throw new Error("provider_token_missing");

      const body: Record<string, unknown> = {
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxOutputTokens,
      };
      if (request.tools.length > 0) {
        body.tools = request.tools;
        body.tool_choice = "auto";
      }

      const response = await options.fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
      if (!response.ok) throw new Error(`provider_http_${response.status}`);

      const parsed = completionSchema.safeParse(await response.json());
      if (!parsed.success) throw new Error("provider_response_invalid");
      const message = parsed.data.choices[0]?.message;
      if (message === undefined) throw new Error("provider_response_invalid");

      const inputTokens = parsed.data.usage?.prompt_tokens ?? 0;
      const outputTokens = parsed.data.usage?.completion_tokens ?? 0;
      const reportedCost = parsed.data.usage?.cost;
      let costMicros = 0;
      if (typeof reportedCost === "number" && Number.isFinite(reportedCost)) {
        costMicros = Math.max(0, Math.round(reportedCost * 1_000_000));
      } else {
        const price = PRICE_PER_MILLION_USD[request.model];
        if (price !== undefined) {
          costMicros = Math.max(
            0,
            Math.round(inputTokens * price.input + outputTokens * price.output),
          );
        }
      }

      return {
        content: message.content ?? null,
        toolCalls: (message.tool_calls ?? []).map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
        inputTokens,
        outputTokens,
        costMicros,
      };
    },
  };
}
