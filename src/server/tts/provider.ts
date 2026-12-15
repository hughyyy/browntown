/**
 * The TTS adapter (`FR-46`, `FR-47`, `D-40`): one function setting in, MP3 bytes out.
 *
 * The registry's `tts` row decides the provider (`D-44`, `NFR-14`), so swapping
 * the voice is a console change and never a redeploy:
 *
 * | provider | what it means here |
 * |----------|--------------------|
 * | `local`  | no server voice is configured; the client's browser engine is the day-one voice (`D-40`) |
 * | `xai`    | `POST {XAI_BASE_URL}/audio/speech`, Bearer token decrypted per call (`D-50`) |
 *
 * `local` — and any provider without an adapter — refuses `synthesize` with
 * `tts_unavailable` (503). That is a configuration state the route reports, not
 * a failure: the client already knows to stay on Web Speech (`NFR-15`).
 *
 * The token is read from `provider_settings` on every call and never leaves this
 * module. The HTTP client is injected so tests script responses without a
 * network, and the 20-second timeout bounds a slow provider.
 *
 * The request body is OpenAI-compatible (`{model, voice, input,
 * response_format}`). xAI's native speech endpoint takes `voice_id`/`language`
 * and no model, so the `model` here is whatever the console's function map holds
 * (`grok-voice-latest` by default) and `XAI_BASE_URL` exists precisely so a
 * compatible gateway can be pointed at instead.
 */
import type { FunctionSetting, ProviderName } from "../../shared/types.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { createProviderService } from "../providers/service.js";

/** Injected HTTP client; `fetch` satisfies it. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TtsVoice {
  /** The provider's voice id, stored verbatim in `users.tts_voice`. */
  id: string;
  /** Human label for the profile selector. */
  label: string;
}

/**
 * The built-in xAI voice roster (`GET /v1/tts/voices`, read 2026-12-15).
 * Ids are case-insensitive at the provider; this list decides what the profile
 * selector offers, so an unlisted custom voice id is still accepted from the
 * function map but never offered to people.
 */
const VOICE_IDS = [
  "ara",
  "eve",
  "leo",
  "rex",
  "sal",
  "altair",
  "atlas",
  "carina",
  "castor",
  "celeste",
  "cosmo",
  "helios",
  "helix",
  "iris",
  "kepler",
  "lumen",
  "luna",
  "lux",
  "naksh",
  "orion",
  "perseus",
  "rigel",
  "sirius",
  "ursa",
  "zagan",
  "zenith",
] as const;

export const TTS_VOICES: readonly TtsVoice[] = VOICE_IDS.map((id) => ({
  id,
  label: id.charAt(0).toUpperCase() + id.slice(1),
}));

/** `eve` is the provider's own default, so a fresh account sounds like everyone else's. */
export const DEFAULT_TTS_VOICE = "eve";

/**
 * The OpenAI-compatible surface requires a model name and the registry may hold
 * none; this is the provider's current voice model, overridable by the console.
 */
export const DEFAULT_XAI_TTS_MODEL = "grok-voice-latest";

export const TTS_TIMEOUT_MS = 20_000;

/** Bounds the audio a single message may produce; the route reports the cap. */
export const TTS_TEXT_CAP = 2000;

const XAI_BASE_URL = "https://api.x.ai/v1";

export function isTtsVoice(value: string): boolean {
  return (VOICE_IDS as readonly string[]).includes(value);
}

/** What the registry's `tts` row resolves to, with the caller's own voice applied. */
export interface TtsResolution {
  provider: ProviderName | "local";
  model: string | null;
  /** The effective voice id; null when the provider has no server voice. */
  voice: string | null;
  /** The stored function setting, for the route's `provider` field. */
  setting: FunctionSetting;
}

export interface TtsProvider {
  /** The xAI roster; empty when the configured provider has no server voice. */
  voices(): readonly TtsVoice[];
  /** Reads the function setting per call, so a console change takes effect live. */
  resolve(userVoice: string | null): TtsResolution;
  /** True when `synthesize` can be called: exactly xAI with a stored token. */
  isConfigured(): boolean;
  /** MP3 bytes for `text`; throws `tts_unavailable` / `provider_failure`. */
  synthesize(input: { text: string; voice: string }): Promise<Buffer>;
}

export interface TtsProviderOptions {
  db: Db;
  /** `config.tokenEncKey`; null means provider rows cannot be read (`D-50`). */
  tokenKey: string | null;
  /** Defaults to `process.env.XAI_BASE_URL`, then the public API. */
  baseUrl?: string;
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
}

export function createTtsProvider(options: TtsProviderOptions): TtsProvider {
  const providers = createProviderService(options.db, { tokenKey: options.tokenKey });
  const readToken = (provider: ProviderName): string | null => providers.readToken(provider);
  // Resolve lazily so a test (or a runtime that replaces `fetch`) installs its
  // stand-in after the plugin is constructed.
  const http: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  // A configured base URL may carry a trailing slash; the path below adds one.
  const base = (options.baseUrl ?? process.env.XAI_BASE_URL ?? XAI_BASE_URL).replace(/\/+$/, "");

  /** The stored `tts` row, or the registry default when there is none. */
  function setting(): FunctionSetting {
    const found = providers.listFunctions().find((row) => row.function === "tts");
    // `listFunctions` always returns all five, so this is the defensive branch.
    return found ?? { function: "tts", provider: "local", model: null, voice: null };
  }

  return {
    voices(): readonly TtsVoice[] {
      return setting().provider === "xai" ? TTS_VOICES : [];
    },

    resolve(userVoice: string | null): TtsResolution {
      const current = setting();
      if (current.provider !== "xai") {
        return { provider: current.provider, model: current.model, voice: null, setting: current };
      }
      const voice = userVoice ?? current.voice ?? DEFAULT_TTS_VOICE;
      return {
        provider: current.provider,
        model: current.model ?? DEFAULT_XAI_TTS_MODEL,
        voice,
        setting: current,
      };
    },

    isConfigured(): boolean {
      return setting().provider === "xai" && readToken("xai") !== null;
    },

    async synthesize(input: { text: string; voice: string }): Promise<Buffer> {
      const current = setting();
      if (current.provider !== "xai") {
        throw new AppError(
          "tts_unavailable",
          "No server voice is configured; this account uses the browser engine.",
          503,
        );
      }
      const token = readToken("xai");
      if (token === null) {
        throw new AppError("tts_unavailable", "The xAI voice is not configured.", 503);
      }

      let response: Response;
      try {
        response = await http(`${base}/audio/speech`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "audio/mpeg",
          },
          body: JSON.stringify({
            model: current.model ?? DEFAULT_XAI_TTS_MODEL,
            voice: input.voice,
            input: input.text,
            response_format: "mp3",
          }),
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
        });
      } catch {
        // A timeout or a refused connection is the provider's failure, not ours.
        throw new AppError("provider_failure", "The voice provider could not be reached.", 502);
      }
      if (!response.ok) {
        throw new AppError(
          "provider_failure",
          `The voice provider refused the request (${response.status}).`,
          502,
        );
      }

      // A gateway that answers 200 with a JSON error is still a failure.
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("json")) {
        throw new AppError("provider_failure", "The voice provider returned no audio.", 502);
      }
      let audio: Buffer;
      try {
        audio = Buffer.from(await response.arrayBuffer());
      } catch {
        throw new AppError("provider_failure", "The voice provider returned no audio.", 502);
      }
      if (audio.length === 0) {
        throw new AppError("provider_failure", "The voice provider returned no audio.", 502);
      }
      return audio;
    },
  };
}
