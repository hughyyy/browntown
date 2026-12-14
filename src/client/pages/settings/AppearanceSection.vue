<script setup lang="ts">
/**
 * Appearance (`D-09`, `D-31`, `FR-33`): six palette pairs, each previewed as a
 * light/dark miniature and applied only when chosen; mode is `system`, `light`
 * or `dark`. The choice is written to `PATCH /api/me` when signed in and kept
 * on the device otherwise (the device copy is what paints before first frame).
 */
import { computed, ref } from "vue";
import type { ThemeMode } from "../../../shared/types";
import { useSession } from "../../session";
import { THEME_MODE_LABELS, THEME_MODES } from "../../theme/mode";
import { useTheme } from "../../theme/useTheme";
import { announce } from "../../ui/status";

const { mode, activePairKey, activePair, pairs, setMode, setPair } = useTheme();
const { signedIn, savePreferences } = useSession();

const saving = ref(false);
const saveError = ref<string | null>(null);

const currentName = computed(() => activePair.value.name);
const syncNote = computed(() =>
  signedIn.value
    ? "Saved to your account, so every device follows."
    : "Saved on this device. Sign in to sync it to your account.",
);

async function persist(): Promise<void> {
  if (!signedIn.value) {
    announce("Appearance saved on this device.");
    return;
  }
  saving.value = true;
  saveError.value = null;
  try {
    await savePreferences({ theme: activePair.value.dark, themeMode: mode.value });
    announce("Appearance saved.");
  } catch (cause) {
    saveError.value = cause instanceof Error ? cause.message : "The appearance could not be saved.";
  } finally {
    saving.value = false;
  }
}

function choosePair(key: string): void {
  setPair(key);
  void persist();
}

function chooseMode(next: ThemeMode): void {
  setMode(next);
  void persist();
}
</script>

<template>
  <section id="appearance" class="section" aria-labelledby="appearance-heading">
    <h2 id="appearance-heading" class="section__heading">Appearance</h2>
    <p class="muted section__lede">
      Theme is <strong>{{ currentName }}</strong>, {{ THEME_MODE_LABELS[mode].toLowerCase() }} mode.
      {{ syncNote }}
    </p>

    <p v-if="saveError" class="form__error" role="alert">{{ saveError }}</p>

    <fieldset class="modes">
      <legend class="field__label">Mode</legend>
      <div class="modes__options">
        <label v-for="option in THEME_MODES" :key="option" class="modes__option">
          <input
            type="radio"
            name="theme-mode"
            :value="option"
            :checked="mode === option"
            :disabled="saving"
            @change="chooseMode(option)"
          />
          {{ THEME_MODE_LABELS[option] }}
        </label>
      </div>
      <p class="field__hint">
        System follows the operating system’s light/dark setting and switches with it.
      </p>
    </fieldset>

    <fieldset class="pairs">
      <legend class="field__label">Palette pair</legend>
      <div class="pairs__grid">
        <button
          v-for="pair in pairs"
          :key="pair.key"
          type="button"
          class="tile"
          :class="{ 'tile--active': pair.key === activePairKey }"
          :aria-pressed="pair.key === activePairKey"
          :aria-label="`${pair.name}: ${pair.label} preview`"
          :disabled="saving"
          @click="choosePair(pair.key)"
        >
          <span class="tile__preview" aria-hidden="true">
            <span class="tile__half" :data-theme="pair.light">
              <span class="tile__bubble"></span>
              <span class="tile__line"></span>
              <span class="tile__line tile__line--short"></span>
            </span>
            <span class="tile__half" :data-theme="pair.dark">
              <span class="tile__bubble"></span>
              <span class="tile__line"></span>
              <span class="tile__line tile__line--short"></span>
            </span>
          </span>
          <span class="tile__name">{{ pair.name }}</span>
          <span class="tile__caption">{{ pair.label }}</span>
        </button>
      </div>
    </fieldset>

    <p class="field__hint">
      Every pair is checked for WCAG 2.2 AA contrast in both modes; nothing changes until you
      choose a pair.
    </p>
  </section>
</template>

<style scoped>
.modes {
  margin: 0 0 24px;
  padding: 0;
  border: 0;
}

.modes__options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin: 8px 0;
}

.modes__option {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  font-size: var(--fs-14);
}

.pairs {
  margin: 0;
  padding: 0;
  border: 0;
}

.pairs__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin: 8px 0 16px;
}

.tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.tile:hover:not(:disabled) {
  border-color: var(--line-strong);
}

.tile--active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.tile:disabled {
  cursor: progress;
}

.tile__preview {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px;
  margin-bottom: 6px;
  overflow: hidden;
  border-radius: var(--radius-md);
}

.tile__half {
  display: flex;
  flex-direction: column;
  gap: 3px;
  justify-content: flex-end;
  min-height: 56px;
  padding: 7px 6px;
  background: var(--bg);
}

.tile__bubble {
  width: 58%;
  height: 9px;
  border-radius: var(--radius-pill);
  background: var(--accent);
}

.tile__line {
  width: 100%;
  height: 3px;
  border-radius: 2px;
  background: var(--line-strong);
}

.tile__line--short {
  width: 62%;
}

.tile__name {
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
}

.tile__caption {
  font-size: var(--fs-12);
  color: var(--text-2);
}
</style>
