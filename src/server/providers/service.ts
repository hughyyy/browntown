/**
 * The provider registry (`FR-52a`, `D-44`, `D-50`): which token each provider
 * has, and which provider/model/voice serves each product function.
 *
 * Tokens are write-only. The status list decrypts only to compute `last4`; when
 * `TOKEN_ENC_KEY` is absent or a row cannot be read, `last4` is null and the
 * entry still reports `configured`, so the console never breaks on a bad row.
 *
 * The five functions always have a setting: a stored row wins entirely, and a
 * function with no row reports the default below. Defaults follow the settled
 * decisions — local whisper `small` for transcripts (`D-25`), browser TTS on day
 * one (`D-40`), Klipy for GIFs (`D-27`), Scrappey for web search, xAI as the
 * agent default until an agent carries its own model (`D-43`).
 */
import type {
  FunctionName,
  FunctionSetting,
  ProviderName,
  ProviderStatus,
} from "../../shared/types.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { createTokenCipher } from "./crypto.js";

/** Exhaustive by construction: a new `ProviderName` member breaks the build here. */
const PROVIDER_SET: Record<ProviderName, true> = {
  klipy: true,
  xai: true,
  openrouter: true,
  huggingface: true,
  scrappey: true,
};

const FUNCTION_SET: Record<FunctionName, true> = {
  transcription: true,
  agents: true,
  tts: true,
  gifs: true,
  web_search: true,
};

export const PROVIDER_NAMES = Object.keys(PROVIDER_SET) as readonly ProviderName[];
export const FUNCTION_NAMES = Object.keys(FUNCTION_SET) as readonly FunctionName[];

export const FUNCTION_DEFAULTS: Record<FunctionName, FunctionSetting> = {
  transcription: { function: "transcription", provider: "local", model: "small", voice: null },
  agents: { function: "agents", provider: "xai", model: null, voice: null },
  tts: { function: "tts", provider: "local", model: null, voice: null },
  gifs: { function: "gifs", provider: "klipy", model: null, voice: null },
  web_search: { function: "web_search", provider: "scrappey", model: null, voice: null },
};

export function isProviderName(value: string): value is ProviderName {
  return Object.hasOwn(PROVIDER_SET, value);
}

export function isFunctionName(value: string): value is FunctionName {
  return Object.hasOwn(FUNCTION_SET, value);
}

/** `local` is not a provider: the box runs the function itself. */
export function isFunctionProvider(value: string): value is ProviderName | "local" {
  return value === "local" || isProviderName(value);
}

/** Tokens shorter than this are never partially echoed. */
const MIN_MASKABLE_TOKEN = 8;

function maskLast4(token: string): string | null {
  return token.length >= MIN_MASKABLE_TOKEN ? token.slice(-4) : null;
}

function normalizeOptional(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

interface ProviderRow {
  provider: string;
  token_ciphertext: string;
  key_id: string;
  updated_at: number;
}

interface FunctionRow {
  function: string;
  provider: string;
  model: string | null;
  voice: string | null;
  updated_at: number;
}

export interface ProviderService {
  listProviders(): ProviderStatus[];
  /** Plaintext token for a provider request, or null; never returned by a route. */
  readToken(provider: ProviderName): string | null;
  setProviderToken(provider: ProviderName, token: string): ProviderStatus;
  /** True when a row was removed. */
  removeProviderToken(provider: ProviderName): boolean;
  listFunctions(): FunctionSetting[];
  setFunction(
    name: FunctionName,
    setting: { provider: ProviderName | "local"; model?: string | null; voice?: string | null },
  ): FunctionSetting;
}

export function createProviderService(
  db: Db,
  options: { tokenKey: string | null; now?: () => number },
): ProviderService {
  const now = options.now ?? Date.now;

  /** Null when the key is missing or the row cannot be read; never throws. */
  function last4Of(envelope: string): string | null {
    try {
      return maskLast4(createTokenCipher(options.tokenKey).decrypt(envelope));
    } catch {
      return null;
    }
  }

  return {
    readToken(provider: ProviderName): string | null {
      const row = db.get<ProviderRow>(
        `SELECT * FROM provider_settings WHERE provider = ?`,
        provider,
      );
      if (row === undefined) return null;
      try {
        return createTokenCipher(options.tokenKey).decrypt(row.token_ciphertext);
      } catch {
        return null;
      }
    },

    listProviders(): ProviderStatus[] {
      const rows = db.all<ProviderRow>(`SELECT * FROM provider_settings`);
      const byName = new Map(rows.map((row) => [row.provider, row]));
      return PROVIDER_NAMES.map((provider) => {
        const row = byName.get(provider);
        if (row === undefined) {
          return { provider, configured: false, updatedAt: null, last4: null };
        }
        return {
          provider,
          configured: true,
          updatedAt: row.updated_at,
          last4: last4Of(row.token_ciphertext),
        };
      });
    },

    setProviderToken(provider: ProviderName, token: string): ProviderStatus {
      const value = token.trim();
      if (value === "") throw new AppError("invalid_token", "A provider token is required.", 400);
      const cipher = createTokenCipher(options.tokenKey);
      const at = now();
      const envelope = cipher.encrypt(value);
      db.run(
        `INSERT INTO provider_settings (provider, token_ciphertext, key_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE
           SET token_ciphertext = excluded.token_ciphertext,
               key_id = excluded.key_id,
               updated_at = excluded.updated_at`,
        provider,
        envelope,
        cipher.keyId,
        at,
      );
      return { provider, configured: true, updatedAt: at, last4: maskLast4(value) };
    },

    removeProviderToken(provider: ProviderName): boolean {
      return db.run(`DELETE FROM provider_settings WHERE provider = ?`, provider).changes > 0;
    },

    listFunctions(): FunctionSetting[] {
      const rows = db.all<FunctionRow>(`SELECT * FROM function_settings`);
      const byName = new Map(rows.map((row) => [row.function, row]));
      return FUNCTION_NAMES.map((name) => {
        const row = byName.get(name);
        // A hand-edited provider name falls back to the default rather than
        // leaking an unknown value into a typed response.
        if (row === undefined || !isFunctionProvider(row.provider)) {
          return FUNCTION_DEFAULTS[name];
        }
        return { function: name, provider: row.provider, model: row.model, voice: row.voice };
      });
    },

    setFunction(
      name: FunctionName,
      setting: { provider: ProviderName | "local"; model?: string | null; voice?: string | null },
    ): FunctionSetting {
      const at = now();
      const model = normalizeOptional(setting.model);
      const voice = normalizeOptional(setting.voice);
      db.run(
        `INSERT INTO function_settings (function, provider, model, voice, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(function) DO UPDATE
           SET provider = excluded.provider,
               model = excluded.model,
               voice = excluded.voice,
               updated_at = excluded.updated_at`,
        name,
        setting.provider,
        model,
        voice,
        at,
      );
      return { function: name, provider: setting.provider, model, voice };
    },
  };
}
