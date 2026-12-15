/**
 * One read-aloud voice at a time (`FR-46`): the local browser path speaks with
 * `speechSynthesis`, the xAI path fetches a WAV/MP3 blob and plays it through
 * one shared `Audio` element. The module owns the singleton state so the
 * message action, the inline bar and the Settings preview never overlap.
 */
import { readonly, ref } from "vue";
import { ApiError, isAbortError, request } from "../api";
import { reportClientEvent } from "../client-events";
import { useSession } from "../session";
import { resumeAudio } from "./media";
import { pauseAllPlayback } from "./playback-registry";

export type TtsProvider = "local" | "xai";
export type ReadAloudStatus = "loading" | "playing" | "paused" | "error" | null;

export interface TtsVoice {
  id: string;
  label: string;
}

export interface TtsVoices {
  provider: TtsProvider;
  entitled: boolean;
  voices: TtsVoice[];
  defaultVoice: string | null;
}

export const TTS_PREVIEW_TEXT =
  "Hello from BrownTown. This is what reading messages aloud sounds like.";

const activeId = ref<number | null>(null);
const previewing = ref(false);
const status = ref<ReadAloudStatus>(null);
const error = ref<string | null>(null);
const provider = ref<TtsProvider | null>(null);

export const readAloud = {
  activeId: readonly(activeId),
  previewing: readonly(previewing),
  status: readonly(status),
  error: readonly(error),
  provider: readonly(provider),
};

let info: TtsVoices | null = null;
let infoPromise: Promise<TtsVoices> | null = null;

function normaliseVoice(value: unknown): TtsVoice | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id : null;
  const label = typeof row.label === "string" ? row.label : id;
  return id !== null && id !== "" && label !== null && label !== "" ? { id, label } : null;
}

function normaliseInfo(raw: unknown): TtsVoices {
  const row = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const providerValue = row.provider;
  const chosen: TtsProvider = providerValue === "xai" ? "xai" : "local";
  const voices = Array.isArray(row.voices)
    ? row.voices.map(normaliseVoice).filter((voice): voice is TtsVoice => voice !== null)
    : [];
  return {
    provider: chosen,
    entitled: chosen === "local" ? row.entitled !== false : row.entitled === true,
    voices,
    defaultVoice: typeof row.defaultVoice === "string" && row.defaultVoice !== "" ? row.defaultVoice : null,
  };
}

/** Provider info for Settings and the read-aloud path; cached until forced. */
export async function loadTtsVoices(force = false): Promise<TtsVoices> {
  if (info !== null && !force) return info;
  if (infoPromise !== null && !force) return infoPromise;
  infoPromise = request<unknown>("/api/tts/voices")
    .then((raw) => {
      info = normaliseInfo(raw);
      return info;
    })
    .finally(() => {
      infoPromise = null;
    });
  return infoPromise;
}

export function ttsProviderLabel(value: TtsProvider | null): string {
  if (value === "xai") return "xAI";
  if (value === "local") return "This device";
  return "Read aloud";
}

/** The device's own speech voices; the server cannot know these. */
export function systemVoices(): TtsVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const seen = new Set<string>();
  const result: TtsVoice[] = [];
  for (const voice of window.speechSynthesis.getVoices()) {
    const id = voice.voiceURI !== "" ? voice.voiceURI : voice.name;
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    result.push({ id, label: `${voice.name}${voice.lang === "" ? "" : ` (${voice.lang})`}` });
  }
  return result;
}

/** Subscribe to the browser's asynchronous voice-list changes. */
export function watchSystemVoices(handler: () => void): () => void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return () => undefined;
  const synth = window.speechSynthesis;
  synth.addEventListener("voiceschanged", handler);
  return () => synth.removeEventListener("voiceschanged", handler);
}

const LOCAL_VOICE_KEY = "browntown.read-aloud-local-voice";

/** The browser voice id is device-local; the server catalog only stores xAI ids. */
export function localTtsVoice(): string | null {
  try {
    const value = localStorage.getItem(LOCAL_VOICE_KEY);
    return value === null || value === "" ? null : value;
  } catch {
    return null;
  }
}

export function saveLocalTtsVoice(value: string | null): void {
  try {
    if (value === null || value === "") localStorage.removeItem(LOCAL_VOICE_KEY);
    else localStorage.setItem(LOCAL_VOICE_KEY, value);
  } catch {
    // A blocked storage area only loses the device preference.
  }
}

function savedVoice(): string | null {
  return useSession().me.value?.media.ttsVoice ?? null;
}

function findSystemVoice(id: string | null): SpeechSynthesisVoice | null {
  if (id === null || typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return (
    window.speechSynthesis
      .getVoices()
      .find((voice) => voice.voiceURI === id || voice.name === id) ?? null
  );
}

let audio: HTMLAudioElement | null = null;
let objectUrl: string | null = null;
let controller: AbortController | null = null;
let generation = 0;

function sharedAudio(): HTMLAudioElement {
  if (audio === null) {
    audio = new Audio();
    audio.preload = "auto";
  }
  return audio;
}

function clearAudio(): void {
  if (audio !== null) {
    audio.onplay = null;
    audio.onpause = null;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  if (objectUrl !== null) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

function clearState(): void {
  activeId.value = null;
  previewing.value = false;
  status.value = null;
  error.value = null;
  provider.value = null;
}

function finish(gen: number): void {
  if (gen !== generation) return;
  clearAudio();
  clearState();
}

/** Stops any speech/audio and clears the bar or preview. */
export function stopReadAloud(): void {
  generation += 1;
  controller?.abort();
  controller = null;
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  clearAudio();
  clearState();
}

function errorText(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === "tts_not_entitled" || cause.status === 403) {
      return "xAI voice isn't enabled for your account. Ask an admin to enable it.";
    }
    if (cause.code === "tts_unavailable") {
      return "Read aloud is unavailable right now.";
    }
    if (cause.code === "text_too_long") {
      return "This message is too long to read aloud.";
    }
    if (cause.code === "no_text") {
      return "This message has no text to read aloud.";
    }
    if (cause.status === 400) {
      return "This message can't be read aloud with the selected voice.";
    }
    if (cause.code === "provider_failure") {
      return "The voice provider couldn't produce audio right now.";
    }
    return cause.message !== "" ? cause.message : "Read aloud failed.";
  }
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return "Read aloud failed.";
}

function unavailable(): ApiError {
  return new ApiError(503, "tts_unavailable", "Read aloud is unavailable right now.");
}

function speakLocal(text: string, voiceId: string | null, gen: number): void {
  if (
    typeof window === "undefined" ||
    !("speechSynthesis" in window) ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    throw unavailable();
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = findSystemVoice(voiceId);
  if (voice !== null) {
    try {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } catch {
      // Some engines expose a voice object the constructor refuses; use default.
    }
  }
  let started = false;
  let startTimer = 0;
  const failLocal = (message: string): void => {
    status.value = "error";
    error.value = message;
    previewing.value = false;
  };
  utterance.onstart = () => {
    if (gen !== generation) return;
    started = true;
    clearTimeout(startTimer);
    status.value = "playing";
  };
  utterance.onpause = () => {
    if (gen === generation) status.value = "paused";
  };
  utterance.onresume = () => {
    if (gen === generation) status.value = "playing";
  };
  utterance.onend = () => {
    clearTimeout(startTimer);
    finish(gen);
  };
  utterance.onerror = (event) => {
    if (gen !== generation) return;
    clearTimeout(startTimer);
    if (event.error === "interrupted" || event.error === "canceled") return;
    failLocal("This voice couldn't finish reading the message.");
  };
  synth.speak(utterance);
  startTimer = window.setTimeout(() => {
    if (gen !== generation || started) return;
    if (synth.getVoices().length === 0) {
      failLocal("This browser has no speech voices available.");
    }
  }, 1_500);
}

async function fetchAudio(
  body: { messageId?: number; text?: string; voice: string | null },
  gen: number,
): Promise<Blob> {
  controller = new AbortController();
  const payload: Record<string, unknown> = {};
  if (body.messageId !== undefined) payload.messageId = body.messageId;
  if (body.text !== undefined) payload.text = body.text;
  if (body.voice !== null) payload.voice = body.voice;
  let response: Response;
  try {
    response = await fetch("/api/tts", {
      method: "POST",
      credentials: "include",
      headers: { accept: "audio/*, application/json", "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (cause) {
    if (isAbortError(cause) || gen !== generation) throw cause;
    throw new ApiError(0, "network", "Can't reach the server. Check your connection.");
  }
  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = undefined;
    }
    const row = errorBody as { error?: { code?: unknown; message?: unknown } } | undefined;
    const code = typeof row?.error?.code === "string" ? row.error.code : `http_${response.status}`;
    const message =
      typeof row?.error?.message === "string" && row.error.message !== ""
        ? row.error.message
        : `Request failed (${response.status}).`;
    throw new ApiError(response.status, code, message);
  }
  return response.blob();
}

async function speakRemote(
  body: { messageId?: number; text?: string; voice: string | null },
  gen: number,
): Promise<void> {
  const blob = await fetchAudio(body, gen);
  if (gen !== generation) return;
  objectUrl = URL.createObjectURL(blob);
  const element = sharedAudio();
  element.onplay = () => {
    if (gen === generation) status.value = "playing";
  };
  element.onpause = () => {
    if (gen !== generation || element.ended) return;
    status.value = "paused";
  };
  element.onended = () => {
    finish(gen);
  };
  element.onerror = () => {
    if (gen !== generation) return;
    status.value = "error";
    error.value = "The read-aloud audio couldn't play.";
  };
  element.src = objectUrl;
  element.currentTime = 0;
  resumeAudio();
  await element.play();
}

async function speak(
  details: TtsVoices,
  text: string,
  voice: string | null,
  gen: number,
  messageId: number | null,
): Promise<void> {
  if (details.provider === "xai" && !details.entitled) {
    throw new ApiError(403, "tts_not_entitled", "xAI voice isn't enabled for this account.");
  }
  if (details.provider === "local") {
    speakLocal(text, voice ?? details.defaultVoice, gen);
    return;
  }
  await speakRemote(
    messageId === null
      ? { text, voice: voice ?? details.defaultVoice }
      : { messageId, voice: voice ?? details.defaultVoice },
    gen,
  );
}

/** Reads one message; a second call stops the first utterance. */
export async function startReadAloud(messageId: number, text: string): Promise<void> {
  stopReadAloud();
  const gen = generation;
  activeId.value = messageId;
  status.value = "loading";
  pauseAllPlayback();
  try {
    const details = await loadTtsVoices();
    if (gen !== generation) return;
    provider.value = details.provider;
    await speak(
      details,
      text,
      details.provider === "local" ? localTtsVoice() : savedVoice(),
      gen,
      messageId,
    );
  } catch (cause) {
    if (gen !== generation || isAbortError(cause)) return;
    reportClientEvent("tts.failed", cause instanceof ApiError ? cause.code : "unknown");
    status.value = "error";
    error.value = errorText(cause);
  }
}

/** Speaks the Settings sample through the current provider and voice. */
export async function previewTtsVoice(voice: string | null, text = TTS_PREVIEW_TEXT): Promise<void> {
  stopReadAloud();
  const gen = generation;
  previewing.value = true;
  status.value = "loading";
  pauseAllPlayback();
  try {
    const details = await loadTtsVoices();
    if (gen !== generation) return;
    provider.value = details.provider;
    await speak(details, text, voice ?? details.defaultVoice, gen, null);
  } catch (cause) {
    if (gen !== generation || isAbortError(cause)) return;
    reportClientEvent("tts.failed", cause instanceof ApiError ? cause.code : "unknown");
    const message = errorText(cause);
    status.value = "error";
    error.value = message;
    previewing.value = false;
    throw new Error(message);
  }
}

/** Play/pause for the active message or preview. */
export function toggleReadAloud(): void {
  if (status.value === "loading" || status.value === "error") return;
  if (status.value === "playing") {
    if (provider.value === "local" && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.pause();
      status.value = "paused";
    } else if (provider.value === "xai" && audio !== null) {
      audio.pause();
      status.value = "paused";
    }
    return;
  }
  if (status.value === "paused") {
    if (provider.value === "local" && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.resume();
      status.value = "playing";
    } else if (provider.value === "xai" && audio !== null) {
      resumeAudio();
      void audio.play().catch(() => {
        status.value = "error";
        error.value = "The read-aloud audio couldn't resume.";
      });
    }
  }
}
