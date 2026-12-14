<script setup lang="ts">
/**
 * Recording a voice note (`FR-19`, `NFR-11`).
 *
 * Press to start, press to stop and send, explicit cancel discards. Live
 * duration and a WebAudio level meter; ten minutes is enforced client-side (and
 * again by the server from ffprobe). `audio/webm;codecs=opus` is requested
 * explicitly; without MediaRecorder the panel offers an audio-file upload
 * instead, which the server normalises to Opus.
 */
import { computed, onBeforeUnmount, ref } from "vue";
import { announce } from "../ui/status";
import { durationLabel } from "./present";
import { uploadFile, UploadFailure } from "./media";
import { withRecordedDuration } from "./webm-duration";
import type { DraftAttachment } from "./types";

const emit = defineEmits<{
  completed: [attachment: DraftAttachment, localUrl: string, durationMs: number];
  /** True when MediaRecorder starts, false on stop, cancel, error or unmount. */
  recording: [active: boolean];
  close: [];
}>();

const MAX_MS = 600_000;
const MAX_MB = 25;

type Phase = "idle" | "recording" | "uploading" | "error";

const phase = ref<Phase>("idle");
const error = ref<string | null>(null);
const elapsedMs = ref(0);
const level = ref(0);
const progress = ref(0);
const persistedBlob = ref<Blob | null>(null);
const persistedDuration = ref(0);
const fileInput = ref<HTMLInputElement | null>(null);
const supported = typeof MediaRecorder !== "undefined";

const recording = computed(() => phase.value === "recording");
const uploading = computed(() => phase.value === "uploading");

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let context: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let frame = 0;
let timer = 0;
let startedAt = 0;
let discarding = false;
let recordingAnnounced = false;

function announceRecording(active: boolean): void {
  if (recordingAnnounced === active) return;
  recordingAnnounced = active;
  emit("recording", active);
}

function pickMime(): string | null {
  const options = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const option of options) {
    if (MediaRecorder.isTypeSupported(option)) return option;
  }
  return null;
}

function teardownAudio(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  clearInterval(timer);
  timer = 0;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  analyser = null;
  if (context !== null) {
    void context.close().catch(() => undefined);
    context = null;
  }
  level.value = 0;
}

function measure(): void {
  if (analyser === null) return;
  const data = new Uint8Array(analyser.fftSize);
  frame = requestAnimationFrame(measure);
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (const sample of data) {
    const centred = (sample - 128) / 128;
    sum += centred * centred;
  }
  const rms = Math.sqrt(sum / data.length);
  level.value = Math.min(1, rms * 3.2);
}

async function start(): Promise<void> {
  if (phase.value !== "idle" && phase.value !== "error") return;
  error.value = null;
  const mime = supported ? pickMime() : null;
  if (!supported) {
    error.value = "Recording isn't supported in this browser. Upload an audio file instead.";
    phase.value = "error";
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (cause) {
    const name = cause instanceof DOMException ? cause.name : "";
    error.value =
      name === "NotAllowedError"
        ? "Microphone access was refused. Allow it in the browser, or upload an audio file."
        : name === "NotFoundError"
          ? "No microphone was found. Upload an audio file instead."
          : "The microphone couldn't be opened. Upload an audio file instead.";
    phase.value = "error";
    return;
  }

  chunks = [];
  discarding = false;
  elapsedMs.value = 0;
  level.value = 0;
  startedAt = Date.now();
  try {
    recorder = mime === null ? new MediaRecorder(stream) : new MediaRecorder(stream, { mimeType: mime });
  } catch {
    teardownAudio();
    error.value = "This browser can't record audio. Upload an audio file instead.";
    phase.value = "error";
    return;
  }
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onstop = () => void finalise();
  recorder.onerror = () => {
    error.value = "The recording stopped unexpectedly.";
    phase.value = "error";
    announceRecording(false);
    teardownAudio();
  };
  recorder.start(250);
  phase.value = "recording";
  announceRecording(true);
  announce("Recording. Press stop to send, or cancel.");

  context = new AudioContext();
  void context.resume().catch(() => undefined);
  analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  frame = requestAnimationFrame(measure);

  timer = window.setInterval(() => {
    elapsedMs.value = Date.now() - startedAt;
    if (elapsedMs.value >= MAX_MS) {
      announce("Ten minutes reached; sending the voice note.");
      stopAndSend();
    }
  }, 100);
}

function stopAndSend(): void {
  if (phase.value !== "recording" || recorder === null) return;
  discarding = false;
  announceRecording(false);
  recorder.stop();
}

function cancel(): void {
  if (phase.value === "recording" && recorder !== null) {
    discarding = true;
    announceRecording(false);
    recorder.stop();
    return;
  }
  reset();
  emit("close");
}

function reset(): void {
  phase.value = "idle";
  error.value = null;
  elapsedMs.value = 0;
  progress.value = 0;
  persistedBlob.value = null;
  persistedDuration.value = 0;
  discarding = false;
}

async function finalise(): Promise<void> {
  const duration = Date.now() - startedAt;
  const mime = recorder?.mimeType ?? "audio/webm";
  const blob = new Blob(chunks, { type: mime });
  chunks = [];
  teardownAudio();
  recorder = null;
  announceRecording(false);

  if (discarding) {
    reset();
    announce("Recording discarded.");
    emit("close");
    return;
  }
  const prepared = await withRecordedDuration(blob, Math.max(1, duration));
  persistedBlob.value = prepared;
  persistedDuration.value = duration;
  await upload(prepared, duration);
}

async function upload(blob: Blob, duration: number): Promise<void> {
  phase.value = "uploading";
  progress.value = 0;
  error.value = null;
  try {
    const attachment = await uploadFile(blob, "voice", (fraction) => {
      progress.value = fraction;
    });
    const localUrl = URL.createObjectURL(blob);
    announce("Voice note sent.");
    emit("completed", attachment, localUrl, attachment.durationMs ?? duration);
    reset();
    emit("close");
  } catch (cause) {
    phase.value = "error";
    error.value =
      cause instanceof UploadFailure ? cause.message : "The voice note couldn't be uploaded.";
  }
}

function retryUpload(): void {
  const blob = persistedBlob.value;
  if (blob === null) return;
  void upload(blob, persistedDuration.value);
}

function chooseFile(): void {
  fileInput.value?.click();
}

async function onFile(event: Event): Promise<void> {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const file = target.files?.[0];
  target.value = "";
  if (file === undefined) return;
  if (file.size > MAX_MB * 1024 * 1024) {
    error.value = "Audio files are limited to 25 MB.";
    phase.value = "error";
    return;
  }
  phase.value = "uploading";
  progress.value = 0;
  error.value = null;
  try {
    const attachment = await uploadFile(file, "voice", (fraction) => {
      progress.value = fraction;
    });
    const localUrl = URL.createObjectURL(file);
    announce("Voice note sent.");
    emit("completed", attachment, localUrl, attachment.durationMs ?? 0);
    reset();
    emit("close");
  } catch (cause) {
    phase.value = "error";
    error.value =
      cause instanceof UploadFailure ? cause.message : "The audio file couldn't be uploaded.";
  }
}

onBeforeUnmount(() => {
  announceRecording(false);
  if (recorder !== null && recorder.state !== "inactive") {
    discarding = true;
    recorder.stop();
  }
  teardownAudio();
});
</script>

<template>
  <div class="recorder" role="group" aria-labelledby="recorder-heading">
    <h2 id="recorder-heading" class="visually-hidden">Voice note</h2>

    <p class="recorder__status" role="status">
      <template v-if="recording">Recording {{ durationLabel(elapsedMs) }} of 10:00</template>
      <template v-else-if="uploading">Uploading {{ Math.round(progress * 100) }}%</template>
      <template v-else-if="phase === 'error'">Recording unavailable</template>
      <template v-else>Record a voice note</template>
    </p>

    <div v-if="recording" class="recorder__live">
      <span class="recorder__time">{{ durationLabel(elapsedMs) }}</span>
      <span class="recorder__meter" aria-hidden="true">
        <span class="recorder__meter-fill" :style="{ width: `${Math.round(level * 100)}%` }"></span>
      </span>
    </div>

    <div v-if="uploading" class="recorder__progress" aria-hidden="true">
      <span class="recorder__progress-fill" :style="{ width: `${Math.round(progress * 100)}%` }"></span>
    </div>

    <p v-if="error" class="recorder__error" role="alert">{{ error }}</p>

    <div class="recorder__actions">
      <template v-if="recording">
        <button type="button" class="button" @click="cancel">Cancel</button>
        <button type="button" class="button button--primary" @click="stopAndSend">
          Stop and send
        </button>
      </template>
      <template v-else-if="uploading">
        <button type="button" class="button" disabled>Uploading…</button>
      </template>
      <template v-else-if="phase === 'error'">
        <button v-if="persistedBlob !== null" type="button" class="button button--primary" @click="retryUpload">
          Retry upload
        </button>
        <button type="button" class="button" @click="chooseFile">Upload an audio file</button>
        <button type="button" class="button button--quiet" @click="cancel">Close</button>
      </template>
      <template v-else>
        <button type="button" class="button button--primary" :disabled="!supported" @click="start">
          Start recording
        </button>
        <button type="button" class="button" @click="chooseFile">Upload an audio file</button>
        <button type="button" class="button button--quiet" @click="cancel">Close</button>
      </template>
    </div>

    <p v-if="!supported" class="recorder__hint muted">
      This browser can't record audio. Choosing an audio file still sends a voice note.
    </p>

    <input
      ref="fileInput"
      class="visually-hidden"
      type="file"
      accept="audio/*"
      aria-label="Choose an audio file"
      @change="onFile"
    />
  </div>
</template>

<style scoped>
.recorder {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.recorder__status {
  margin: 0;
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
}

.recorder__live {
  display: flex;
  gap: 8px;
  align-items: center;
}

.recorder__time {
  flex: none;
  font-size: var(--fs-14);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

.recorder__meter {
  position: relative;
  flex: 1;
  height: 10px;
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  overflow: hidden;
}

.recorder__meter-fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: inherit;
  background: var(--accent);
  transition: width 80ms linear;
}

.recorder__progress {
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  overflow: hidden;
}

.recorder__progress-fill {
  display: block;
  height: 100%;
  background: var(--accent);
}

.recorder__error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.recorder__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.recorder__hint {
  margin: 0;
  font-size: var(--fs-12);
}

@media (prefers-reduced-motion: reduce) {
  .recorder__meter-fill {
    transition: none;
  }
}
</style>
