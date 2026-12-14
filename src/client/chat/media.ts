/**
 * Media the composer and the voice player own (`FR-17`, `FR-19`, `FR-20`):
 * multipart uploads with progress, the GIF URL mirror, and the client-side
 * waveform the server never computes.
 *
 * Upload progress needs `XMLHttpRequest` — `fetch` cannot report it — so that
 * one path leaves the shared `request()` wrapper. Waveform peaks are decoded
 * with WebAudio and cached in IndexedDB by attachment id; a decode that fails
 * (Safari cannot always decode Ogg Opus) answers `null` and the player falls
 * back to a plain seek bar.
 */
import { request } from "../api";
import { readRecord, writeRecord, type WaveformRecord } from "./idb";
import type { DraftAttachment } from "./types";

const WAVEFORM_BUCKETS = 64;

/** A failed upload, with the server's code when there was one. */
export class UploadFailure extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "UploadFailure";
    this.status = status;
    this.code = code;
  }
}

function parseErrorBody(text: string): { code: string; message: string } | null {
  try {
    const payload = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    if (typeof payload.error?.code === "string" && typeof payload.error.message === "string") {
      return { code: payload.error.code, message: payload.error.message };
    }
  } catch {
    // Not JSON; the status alone is the answer.
  }
  return null;
}

/** `POST /api/uploads` with real progress; resolves with the draft attachment. */
export function uploadFile(
  file: Blob,
  kind: "photo" | "gif" | "voice",
  onProgress?: (fraction: number) => void,
): Promise<DraftAttachment> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("kind", kind);
    const name = file instanceof File && file.name !== "" ? file.name : `${kind}.webm`;
    form.append("file", file, name);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.withCredentials = true;
    xhr.setRequestHeader("accept", "application/json");

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onerror = () =>
      reject(new UploadFailure(0, "network", "The upload could not reach the server."));
    xhr.onabort = () => reject(new UploadFailure(0, "aborted", "The upload was cancelled."));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const payload = JSON.parse(xhr.responseText) as DraftAttachment;
          if (typeof payload.id !== "number" || typeof payload.url !== "string") {
            reject(new UploadFailure(xhr.status, "invalid_response", "The server's answer made no sense."));
            return;
          }
          onProgress?.(1);
          resolve(payload);
        } catch {
          reject(new UploadFailure(xhr.status, "invalid_response", "The server's answer made no sense."));
        }
        return;
      }
      const parsed = parseErrorBody(xhr.responseText);
      reject(
        new UploadFailure(
          xhr.status,
          parsed?.code ?? `http_${xhr.status}`,
          parsed?.message ?? `The upload failed (${xhr.status}).`,
        ),
      );
    };
    xhr.send(form);
  });
}

/** `POST /api/uploads/gif-url`: the server mirrors one copy (`FR-18`). */
export async function uploadGifUrl(url: string): Promise<DraftAttachment> {
  return request<DraftAttachment>("/api/uploads/gif-url", { method: "POST", json: { url } });
}

let audioContext: AudioContext | null = null;

function sharedAudioContext(): AudioContext {
  if (audioContext === null) audioContext = new AudioContext();
  return audioContext;
}

/** Resumes a suspended context; only legal inside a user gesture. */
export function resumeAudio(): void {
  if (audioContext !== null && audioContext.state === "suspended") void audioContext.resume();
}

function peaksFromBuffer(buffer: AudioBuffer): number[] {
  const data = buffer.getChannelData(0);
  const buckets = Math.min(WAVEFORM_BUCKETS, Math.max(8, Math.floor(data.length / 512)));
  const size = Math.max(1, Math.floor(data.length / buckets));
  const peaks: number[] = [];
  for (let index = 0; index < buckets; index += 1) {
    const start = index * size;
    const end = index === buckets - 1 ? data.length : start + size;
    let peak = 0;
    for (let cursor = start; cursor < end; cursor += 1) {
      const sample = data[cursor] ?? 0;
      const magnitude = sample < 0 ? -sample : sample;
      if (magnitude > peak) peak = magnitude;
    }
    peaks.push(Math.max(0.06, Math.min(1, peak)));
  }
  return peaks;
}

/**
 * Peaks for one voice note: the cache first, then `fetch` + `decodeAudioData`.
 * `null` means "decode failed": the caller renders a seek bar instead.
 */
export async function loadWaveform(
  attachmentId: number,
  url: string,
): Promise<number[] | null> {
  const cached = await readRecord<WaveformRecord>("waveforms", attachmentId);
  if (cached !== undefined && Array.isArray(cached.peaks) && cached.peaks.length > 0) {
    return cached.peaks;
  }
  let bytes: ArrayBuffer;
  try {
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) return null;
    bytes = await response.arrayBuffer();
  } catch {
    return null;
  }
  let buffer: AudioBuffer;
  try {
    buffer = await sharedAudioContext().decodeAudioData(bytes);
  } catch {
    return null;
  }
  const peaks = peaksFromBuffer(buffer);
  await writeRecord("waveforms", { attachmentId, peaks });
  return peaks;
}
