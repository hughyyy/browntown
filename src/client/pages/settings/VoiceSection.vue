<script setup lang="ts">
/**
 * Voice (`FR-22`, `D-26`): where transcript text appears, one radio per mode
 * with a one-sentence explanation. The per-message toggle always works; this is
 * only the default. Written with `PATCH /api/me`.
 */
import { ref } from "vue";
import type { TranscriptMode } from "../../../shared/types";
import { useSession } from "../../session";
import { announce } from "../../ui/status";

const { me, signedIn, savePreferences } = useSession();

const saving = ref(false);
const error = ref<string | null>(null);

const OPTIONS: readonly { value: TranscriptMode; label: string; explanation: string }[] = [
  {
    value: "on-play",
    label: "While it plays",
    explanation:
      "Shows the transcript while a voice note plays, and for ten seconds after it ends or pauses.",
  },
  {
    value: "below",
    label: "Always below",
    explanation: "Always shows the transcript under the voice note.",
  },
  {
    value: "hidden",
    label: "Only when I ask",
    explanation: "Hides the transcript until you tap the transcript button on a note.",
  },
];

async function choose(value: TranscriptMode): Promise<void> {
  if (!signedIn.value) return;
  saving.value = true;
  error.value = null;
  try {
    await savePreferences({ transcriptMode: value });
    announce("Voice preference saved.");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "The preference could not be saved.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section id="voice" class="section" aria-labelledby="voice-heading">
    <h2 id="voice-heading" class="section__heading">Voice notes</h2>
    <p class="muted section__lede">
      Voice notes are transcribed automatically. Choose where the text appears; you can always
      reveal or hide it on a single note.
    </p>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to change this preference. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <p v-if="error" class="form__error" role="alert">{{ error }}</p>

      <fieldset class="voice" :disabled="saving">
        <legend class="visually-hidden">Transcript display</legend>
        <div
          v-for="option in OPTIONS"
          :key="option.value"
          class="voice__option"
          :class="{ 'voice__option--active': me?.preferences.transcriptMode === option.value }"
        >
          <label class="voice__label">
            <input
              type="radio"
              name="transcript-mode"
              :value="option.value"
              :checked="me?.preferences.transcriptMode === option.value"
              @change="choose(option.value)"
            />
            <span class="voice__text">
              <span class="voice__name">{{ option.label }}</span>
              <span class="voice__explanation">{{ option.explanation }}</span>
            </span>
          </label>
        </div>
      </fieldset>

      <p class="field__hint">
        Transcripts are searchable whichever mode you choose, and the default is “While it plays”.
      </p>
    </template>
  </section>
</template>

<style scoped>
.voice {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  border: 0;
}

.voice__option {
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.voice__option--active {
  border-color: var(--accent);
}

.voice__label {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 12px 14px;
  cursor: pointer;
}

.voice__label input {
  margin-top: 3px;
}

.voice__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.voice__name {
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
}

.voice__explanation {
  font-size: var(--fs-13);
  color: var(--text-2);
}
</style>
