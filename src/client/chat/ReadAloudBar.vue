<script setup lang="ts">
/**
 * The inline read-aloud bar (`FR-46`): one speaker action at a time, with
 * play/pause and stop. Errors from the TTS route stay next to the message.
 */
import { computed } from "vue";
import Icon from "./Icon.vue";
import {
  readAloud,
  startReadAloud,
  stopReadAloud,
  toggleReadAloud,
  ttsProviderLabel,
} from "./read-aloud";

const props = defineProps<{ messageId: number; text: string }>();

const active = computed(() => readAloud.activeId.value === props.messageId);
const busy = computed(() => readAloud.status.value === "loading");
const playing = computed(() => readAloud.status.value === "playing");
const failed = computed(() => readAloud.status.value === "error");
const label = computed(() => {
  if (readAloud.status.value === "loading") return "Preparing…";
  if (readAloud.status.value === "playing") return "Reading aloud";
  if (readAloud.status.value === "paused") return "Paused";
  if (readAloud.status.value === "error") return "Read aloud failed";
  return "Read aloud";
});

function primary(): void {
  if (failed.value) {
    void startReadAloud(props.messageId, props.text);
    return;
  }
  toggleReadAloud();
}
</script>

<template>
  <div v-if="active" class="read-aloud" role="group" aria-label="Read aloud">
    <Icon :name="busy ? 'spinner' : 'speaker'" :size="15" />
    <span class="read-aloud__label" role="status">{{ label }}</span>
    <span v-if="readAloud.provider.value !== null" class="read-aloud__provider">
      {{ ttsProviderLabel(readAloud.provider.value) }}
    </span>
    <button
      type="button"
      class="read-aloud__button"
      :aria-label="playing ? 'Pause read aloud' : 'Play read aloud'"
      :disabled="busy"
      @click="primary"
    >
      <Icon :name="playing ? 'pause' : 'play'" :size="14" />
    </button>
    <button type="button" class="read-aloud__button" aria-label="Stop read aloud" @click="stopReadAloud">
      <Icon name="stop" :size="13" />
    </button>
    <p v-if="readAloud.error.value !== null" class="read-aloud__error" role="alert">
      {{ readAloud.error.value }}
    </p>
  </div>
</template>

<style scoped>
.read-aloud {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-top: 4px;
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text-2);
  font-size: var(--fs-12);
}

.read-aloud__label {
  color: var(--text);
  font-weight: var(--fw-600);
}

.read-aloud__provider {
  color: var(--text-3);
  font-size: var(--fs-11);
}

.read-aloud__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.read-aloud__button:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.read-aloud__button:disabled {
  opacity: 0.5;
  cursor: wait;
}

.read-aloud__error {
  flex-basis: 100%;
  margin: 2px 0 0;
  color: var(--err);
  font-size: var(--fs-12);
}
</style>
