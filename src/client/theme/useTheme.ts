/**
 * The theme switcher's state: one of six palette pairs (`D-31`) applied over
 * `light` / `dark` / `system` (`D-09`, `FR-33`).
 *
 * A `vuedemonde` "theme" is one palette in one mode, so a pair is two theme ids
 * and `document.documentElement.dataset.theme` gets exactly one of them. The
 * choice is cached on the device here; the account copy lives behind
 * PATCH /api/me once the AUTH stream lands.
 *
 * Version note: `vuedemonde@0.2.1` exports 16 of the 24 theme ids and its
 * published `theme.css` defines only those 16. `styles/vuedemonde-themes.css`
 * carries the eight missing token blocks (copied from the library source), and
 * the labels below cover the ids the package does not label, so `data-theme`,
 * the labels and `themeAccent()` agree with the CSS.
 */
import { computed, readonly, ref } from "vue";
import { THEME_IDS, THEME_LABELS, themeAccent, type ThemeAccent, type ThemeId } from "vuedemonde";
import type { ThemeMode } from "../../shared/types";
import {
  isThemeMode,
  prefersDark,
  readStoredMode,
  resolveMode,
  storeMode,
  watchSystemPrefersDark,
} from "./mode";

/** The 8 themes present in `vuedemonde/theme.css` but absent from its exports. */
const EXTRA_THEME_LABELS = {
  amethyst: "Amethyst (violet dark)",
  sakura: "Sakura (blush pink)",
  lavender: "Lavender (pale violet)",
  lagoon: "Lagoon (cool aqua)",
  citron: "Citron (olive light)",
  clay: "Clay (terracotta)",
  gilt: "Gilt (antique gold)",
  "high-contrast-light": "High Contrast Light",
} as const;

/** Any theme id the stylesheet actually ships. */
export type ThemeName = ThemeId | keyof typeof EXTRA_THEME_LABELS;

const THEME_NAMES: readonly ThemeName[] = [
  ...THEME_IDS,
  ...(Object.keys(EXTRA_THEME_LABELS) as (keyof typeof EXTRA_THEME_LABELS)[]),
];

const LABELS: Record<string, string> = { ...EXTRA_THEME_LABELS, ...THEME_LABELS };

export interface ThemePair {
  key: string;
  label: string;
  /** The half used in dark mode. */
  dark: ThemeName;
  /** The half used in light mode. */
  light: ThemeName;
}

const PAIR_STORAGE_KEY = "browntown.theme-pair";

/** `"Bubblegum"` → `"Bubblegum"`, `"High Contrast (a11y)"` → `"High Contrast"`. */
function shortLabel(name: ThemeName): string {
  return (LABELS[name] ?? name).replace(/\s*\(.*\)$/, "");
}

function pair(key: string, dark: ThemeName, light: ThemeName): ThemePair {
  for (const id of [dark, light]) {
    if (!THEME_NAMES.includes(id)) throw new Error(`Unknown vuedemonde theme: ${id}`);
  }
  return { key, dark, light, label: `${shortLabel(dark)} / ${shortLabel(light)}` };
}

/** The six pairs in switcher order: neutral, warm, violet, pink, green, a11y. */
export const THEME_PAIRS: readonly ThemePair[] = [
  pair("classic", "dark", "light"),
  pair("warm", "late-night", "sunshine"),
  pair("violet", "amethyst", "lavender"),
  pair("blush", "bubblegum", "sakura"),
  pair("green", "matrix", "mint"),
  pair("contrast", "high-contrast", "high-contrast-light"),
];

function readStoredPair(): string {
  if (typeof localStorage === "undefined") return THEME_PAIRS[0].key;
  const raw = localStorage.getItem(PAIR_STORAGE_KEY);
  return THEME_PAIRS.some((candidate) => candidate.key === raw) ? (raw as string) : THEME_PAIRS[0].key;
}

const mode = ref<ThemeMode>(readStoredMode());
const activePairKey = ref<string>(readStoredPair());

const activePair = computed<ThemePair>(
  () => THEME_PAIRS.find((candidate) => candidate.key === activePairKey.value) ?? THEME_PAIRS[0],
);

const themeName = computed<ThemeName>(() =>
  resolveMode(mode.value, prefersDark()) === "dark" ? activePair.value.dark : activePair.value.light,
);

const isDark = computed(() => resolveMode(mode.value, prefersDark()) === "dark");

function apply(): void {
  const root = document.documentElement;
  root.dataset.theme = themeName.value;
  root.style.colorScheme = isDark.value ? "dark" : "light";
}

/** The declared accent of a theme, for the switcher swatches. */
export function accentOf(name: ThemeName): ThemeAccent | null {
  return themeAccent(name as ThemeId);
}

let systemWatcher: (() => void) | null = null;

/** Applies the current theme and keeps `system` in sync. Idempotent. */
export function useTheme() {
  if (systemWatcher === null) {
    systemWatcher = watchSystemPrefersDark(() => {
      if (mode.value === "system") apply();
    });
    apply();
  }

  function setMode(next: ThemeMode): void {
    if (!isThemeMode(next) || next === mode.value) return;
    mode.value = next;
    storeMode(next);
    apply();
  }

  function setPair(key: string): void {
    const next = THEME_PAIRS.find((candidate) => candidate.key === key);
    if (!next || next.key === activePairKey.value) return;
    activePairKey.value = next.key;
    if (typeof localStorage !== "undefined") localStorage.setItem(PAIR_STORAGE_KEY, next.key);
    apply();
  }

  return {
    mode: readonly(mode),
    activePairKey: readonly(activePairKey),
    activePair,
    themeName,
    isDark,
    pairs: THEME_PAIRS,
    setMode,
    setPair,
  };
}
