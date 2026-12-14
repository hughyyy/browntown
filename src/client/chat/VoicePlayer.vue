<script setup lang="ts">
/**
 * Inline voice playback (`FR-20`): play/pause, a waveform seek (the peaks are
 * decoded and cached client-side), duration, 1×/1.5×/2×, and single-note
 * playback. When the waveform cannot be decoded — Safari's Ogg Opus support is
 * not universal — a plain range input replaces it.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { Attachment } from "../../shared/types";
import Icon from "./Icon.vue";
import { loadWaveform, resumeAudio } from "./media";
import { claimPlayback, releasePlayback } from "./playback-registry";
import { durationLabel } from "./present";
import { setPlaying } from "./transcript-mode";

const props = defineProps<{ attachment: Attachment; authorName: string }>();

const SPEEDS = [1, 1.5, 2] as const;
const BAR_COUNT = 56;

const audio = ref<HTMLAudioElement | null>(null);
const playing = ref(false);
const currentMs = ref(0);
const mediaDurationMs = ref(0);
const speedIndex = ref(0);
const peaks = ref<number[] | null>(null);
const waveformFailed = ref(false);
const error = ref<string | null>(null);

const durationMs = computed(() => {
  if (props.attachment.durationMs !== null && props.attachment.durationMs > 0) {
    return props.attachment.durationMs;
  }
  return mediaDurationMs.value;
});

const progress = computed(() => {
  const total = durationMs.value;
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, currentMs.value / total));
});

const speed = computed(() => SPEEDS[speedIndex.value] ?? 1);

const playedLabel = computed(() =>
  playing.value || currentMs.value > 0
    ? durationLabel(currentMs.value)
    : durationLabel(durationMs.value),
);

const bars = computed(() => {
  const values = peaks.value;
  if (values === null) return Array.from({ length: BAR_COUNT }, () => 0.35);
  return values;
});

const pauseSelf = (): void => {
  audio.value?.pause();
};

onMounted(() => {
  const element = audio.value;
  if (element !== null) element.playbackRate = speed.value;
  void loadWaveform(props.attachment.id, props.attachment.url).then((result) => {
    if (result === null) waveformFailed.value = true;
    else peaks.value = result;
  });
});

onBeforeUnmount(() => {
  const element = audio.value;
  releasePlayback(props.attachment.id, pauseSelf);
  if (element !== null) {
    element.pause();
    element.removeAttribute("src");
    element.load();
  }
  // A note that never played must not start the 10 s reveal on teardown.
  if (playing.value) setPlaying(props.attachment.id, false);
});

async function togglePlay(): Promise<void> {
  const element = audio.value;
  if (element === null) return;
  error.value = null;
  if (!element.paused) {
    element.pause();
    return;
  }
  resumeAudio();
  claimPlayback(props.attachment.id, pauseSelf);
  try {
    await element.play();
  } catch {
    error.value = "Playback couldn't start.";
  }
}

function onPlay(): void {
  playing.value = true;
  setPlaying(props.attachment.id, true);
}

function onPause(): void {
  if (!playing.value) return;
  playing.value = false;
  setPlaying(props.attachment.id, false);
}

function onTimeUpdate(): void {
  const element = audio.value;
  if (element !== null) currentMs.value = element.currentTime * 1000;
}

function onLoadedMetadata(): void {
  const element = audio.value;
  if (element !== null && Number.isFinite(element.duration)) {
    mediaDurationMs.value = element.duration * 1000;
  }
}

function cycleSpeed(): void {
  speedIndex.value = (speedIndex.value + 1) % SPEEDS.length;
  const element = audio.value;
  if (element !== null) element.playbackRate = speed.value;
}

function seekTo(ms: number): void {
  const element = audio.value;
  if (element === null) return;
  const total = durationMs.value;
  if (total <= 0) return;
  const next = Math.min(Math.max(ms, 0), total);
  try {
    element.currentTime = next / 1000;
  } catch {
    return;
  }
  currentMs.value = next;
}

function onSeekInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) seekTo(Number(target.value));
}

function seekFromPointer(event: MouseEvent): void {
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) return;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0) return;
  const fraction = (event.clientX - rect.left) / rect.width;
  seekTo(durationMs.value * Math.min(1, Math.max(0, fraction)));
}

function onWaveKey(event: KeyboardEvent): void {
  if (event.key === "ArrowRight" || event.key === "ArrowUp") {
    event.preventDefault();
    seekTo(currentMs.value + 5_000);
  } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
    event.preventDefault();
    seekTo(currentMs.value - 5_000);
  } else if (event.key === "Home") {
    event.preventDefault();
    seekTo(0);
  } else if (event.key === "End") {
    event.preventDefault();
    seekTo(durationMs.value);
  } else if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    void togglePlay();
  }
}
</script>

<template>
  <div class="voice">
    <audio
      ref="audio"
      :src="attachment.url"
      preload="metadata"
      @play="onPlay"
      @pause="onPause"
      @ended="onPause"
      @timeupdate="onTimeUpdate"
      @loadedmetadata="onLoadedMetadata"
      @error="error = 'This voice note couldn\'t be loaded.'"
    ></audio>

    <button
      type="button"
      class="voice__play"
      :aria-label="
        playing
          ? `Pause voice message from ${props.authorName}`
          : `Play voice message from ${props.authorName}`
      "
      @click="togglePlay"
    >
      <Icon :name="playing ? 'pause' : 'play'" :size="16" />
    </button>

    <div class="voice__track">
      <div
        v-if="!waveformFailed"
        class="voice__wave"
        role="slider"
        tabindex="0"
        aria-label="Seek in this voice message"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(durationMs)"
        :aria-valuenow="Math.round(currentMs)"
        :aria-valuetext="`${durationLabel(currentMs)} of ${durationLabel(durationMs)}`"
        @click="seekFromPointer"
        @keydown="onWaveKey"
      >
        <span
          v-for="(height, index) in bars"
          :key="index"
          class="voice__bar"
          :class="{ 'voice__bar--played': index / bars.length <= progress }"
          :style="{ height: `${Math.round(height * 100)}%` }"
        ></span>
      </div>
      <input
        v-else
        class="voice__seek"
        type="range"
        min="0"
        :max="Math.max(1, Math.round(durationMs))"
        :value="Math.round(currentMs)"
        aria-label="Seek in this voice message"
        @input="onSeekInput"
      />
      <span class="voice__time">{{ playedLabel }}</span>
    </div>

    <button
      type="button"
      class="voice__speed"
      :aria-label="`Playback speed ${speed}×. Press to change.`"
      @click="cycleSpeed"
    >
      {{ speed }}×
    </button>

    <p v-if="error" class="voice__error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.voice {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  min-width: 220px;
  max-width: 360px;
  padding: 4px 2px;
}

.voice__play {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--accent-ink);
  cursor: pointer;
}

.voice__track {
  display: flex;
  flex: 1 1 140px;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.voice__wave {
  display: flex;
  flex: 1 1 0;
  gap: 2px;
  align-items: center;
  min-width: 0;
  height: 32px;
  padding: 2px 0;
  cursor: pointer;
}

.voice__wave:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.voice__bar {
  flex: 1 1 0;
  min-width: 0;
  transform-origin: center;
  border-radius: 2px;
  background: var(--text-3);
}

.voice__bar--played {
  background: var(--accent);
}

.voice__seek {
  flex: 1;
  min-width: 100px;
  accent-color: var(--accent);
}

.voice__time {
  flex: none;
  font-size: var(--fs-12);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

.voice__speed {
  flex: none;
  padding: 3px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.voice__speed:hover {
  background: var(--surface-2);
  color: var(--text);
}

.voice__error {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--fs-12);
  color: var(--err);
}
</style>
