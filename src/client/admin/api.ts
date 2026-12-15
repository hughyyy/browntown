/**
 * The admin console's provider and function API (`FR-52a`, `D-44`, `D-50`).
 * Tokens are write-only: the server returns only `{configured, updatedAt,
 * last4}`, and this module never asks for or keeps the plaintext after saving.
 */
import type {
  FunctionName,
  FunctionSetting,
  ProviderName,
  ProviderStatus,
} from "../../shared/types";
import { ApiError, request } from "../api";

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
