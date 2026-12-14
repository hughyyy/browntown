<script setup lang="ts">
/**
 * The transcript block under a voice note (`FR-21`, `FR-22`, `D-26`).
 *
 * The reader's mode decides the default (on-play, below, hidden); the toggle
 * overrides it for this message until the page reloads. Pending and running
 * jobs shimmer, a failure offers a retry, and text is selectable plain text so
 * the browser's own find-in-page can search it.
 */
import { computed } from "vue";
import { useSession } from "../session";
import { useClock } from "./clock";
import { useChat } from "./store";
import { hasOverride, toggleTranscript, transcriptShown } from "./transcript-mode";

const props = defineProps<{ attachmentId: number }>();

const chat = useChat();
const session = useSession();
const now = useClock();

const mode = computed(() => session.me.value?.preferences.transcriptMode ?? "on-play");
const state = computed(() => chat.transcriptFor(props.attachmentId));
const visible = computed(() => transcriptShown(mode.value, props.attachmentId, now.value));
const busy = computed(() => state.value.status === "pending" || state.value.status === "running");
const text = computed(() => (state.value.text ?? "").trim());

/** The detected language, named in the reader's locale when possible. */
const languageLabel = computed(() => {
  const code = state.value.language;
  if (code === null || code === "") return "";
  try {
    if (typeof Intl.DisplayNames === "function") {
      return new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code;
    }
  } catch {
    // An unknown/underspecified code falls back to its own text.
  }
  return code.toUpperCase();
});

const confidenceLabel = computed(() => {
  const value = state.value.confidence;
  if (value === null || !Number.isFinite(value)) return "";
  const percent = Math.round(value <= 1 ? value * 100 : value);
  return `${percent}% confidence`;
});

function toggle(): void {
  toggleTranscript(mode.value, props.attachmentId, now.value);
}
</script>

<template>
  <div class="transcript">
    <p v-if="busy && visible" class="transcript__shimmer" aria-hidden="true">
      <span></span><span></span><span></span>
    </p>
    <p v-if="busy && visible" class="transcript__status">Transcribing…</p>
    <p v-else-if="visible && state.status === 'failed'" class="transcript__error">
      Transcription unavailable.
      <button
        type="button"
        class="transcript__retry"
        :disabled="state.retrying"
        @click="chat.retryTranscription(props.attachmentId)"
      >
        {{ state.retrying ? "Retrying…" : "Retry" }}
      </button>
    </p>
    <template v-else-if="visible && state.status === 'done'">
      <p
        v-if="text !== '' && (languageLabel !== '' || confidenceLabel !== '')"
        class="transcript__meta"
      >
        <span v-if="languageLabel !== ''">{{ languageLabel }}</span>
        <span v-if="confidenceLabel !== ''">{{ confidenceLabel }}</span>
      </p>
      <p v-if="text !== ''" class="transcript__text">{{ text }}</p>
      <p v-else class="transcript__text muted">No speech detected.</p>
    </template>

    <button
      type="button"
      class="transcript__toggle"
      :aria-expanded="visible"
      :aria-label="
        visible
          ? 'Hide this voice message’s transcript'
          : 'Show this voice message’s transcript'
      "
      @click="toggle"
    >
      {{ visible ? "Hide transcript" : "Transcript" }}
      <span v-if="hasOverride(props.attachmentId)" class="visually-hidden">(custom for this message)</span>
    </button>
  </div>
</template>

<style scoped>
.transcript {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}

.transcript__text,
.transcript__error,
.transcript__meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin: 0;
  padding: 0 0 0 10px;
  font-size: var(--fs-11);
  color: var(--text-2);
}

.transcript__status {
  margin: 0;
  padding: 8px 10px;
  border-left: 2px solid var(--line-strong);
  font-size: var(--fs-14);
  line-height: 1.45;
  user-select: text;
  overflow-wrap: anywhere;
}

.transcript__meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin: 0;
  padding: 0 0 0 10px;
  font-size: var(--fs-11);
  color: var(--text-2);
}

.transcript__status {
  padding: 0 0 2px;
  border-left: 0;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.transcript__error {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  border-left-color: var(--warn);
  color: var(--text-2);
}

.transcript__retry {
  padding: 2px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.transcript__retry:hover {
  background: var(--surface-2);
}

.transcript__shimmer {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0 0 2px;
  padding: 8px 10px;
  border-left: 2px solid var(--line);
}

.transcript__shimmer span {
  height: 8px;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--surface-2), var(--surface-3), var(--surface-2));
  background-size: 200% 100%;
  animation: transcript-shimmer 1.4s linear infinite;
}

.transcript__shimmer span:nth-child(2) {
  width: 82%;
}

.transcript__shimmer span:nth-child(3) {
  width: 55%;
}

.transcript__toggle {
  align-self: flex-start;
  padding: 1px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.transcript__toggle:hover {
  color: var(--text);
}

@keyframes transcript-shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .transcript__shimmer span {
    animation: none;
    background: var(--surface-2);
  }
}
</style>
