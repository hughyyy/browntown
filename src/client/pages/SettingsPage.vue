<script setup lang="ts">
import { RouterLink } from "vue-router";
import { THEME_MODE_LABELS, THEME_MODES } from "../theme/mode";
import { accentOf, useTheme } from "../theme/useTheme";

const { mode, activePairKey, pairs, setMode, setPair } = useTheme();

// Read once: theme.css is already loaded, and the declared accents do not change.
const swatches = pairs.map((pair) => ({
  ...pair,
  lightSwatch: accentOf(pair.light)?.from ?? "var(--line-strong)",
  darkSwatch: accentOf(pair.dark)?.from ?? "var(--line-strong)",
}));
</script>

<template>
  <main class="page">
    <header class="page__header">
      <h1>Settings</h1>
      <RouterLink to="/">Back to chat</RouterLink>
    </header>

    <section aria-labelledby="theme-heading">
      <h2 id="theme-heading">Theme</h2>

      <fieldset class="modes">
        <legend>Mode</legend>
        <label v-for="option in THEME_MODES" :key="option" class="modes__option">
          <input
            type="radio"
            name="theme-mode"
            :value="option"
            :checked="mode === option"
            @change="setMode(option)"
          />
          {{ THEME_MODE_LABELS[option] }}
        </label>
      </fieldset>

      <div class="pairs" role="group" aria-labelledby="theme-heading">
        <button
          v-for="pair in swatches"
          :key="pair.key"
          type="button"
          class="pair"
          :class="{ 'pair--active': pair.key === activePairKey }"
          :aria-pressed="pair.key === activePairKey"
          @click="setPair(pair.key)"
        >
          <span class="pair__swatch" aria-hidden="true">
            <span class="pair__half" :style="{ background: pair.lightSwatch }" />
            <span class="pair__half" :style="{ background: pair.darkSwatch }" />
          </span>
          <span class="pair__label">{{ pair.label }}</span>
        </button>
      </div>

      <p class="hint">
        Saved on this device for the first paint; the account-wide preference (FR-33) is written
        with the profile API.
      </p>
    </section>
  </main>
</template>

<style scoped>
.page__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

h2 {
  margin: 32px 0 12px;
  font-size: var(--fs-20);
}

.modes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin: 0 0 20px;
  padding: 0;
  border: 0;
}

.modes legend {
  margin-bottom: 8px;
  color: var(--text-2);
  font-size: var(--fs-13);
}

.modes__option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pairs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
}

.pair {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.pair:hover {
  border-color: var(--line-strong);
}

.pair--active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.pair__swatch {
  display: flex;
  height: 32px;
  overflow: hidden;
  border-radius: 6px;
}

.pair__half {
  flex: 1;
}

.pair__label {
  font-size: var(--fs-13);
}

.hint {
  margin-top: 16px;
  color: var(--text-3);
  font-size: var(--fs-13);
}
</style>
