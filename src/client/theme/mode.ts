/**
 * Light/dark/system mode for the theme switcher (`D-09`, `FR-33`).
 *
 * The mode is cached on the device so the first paint is correct; the account
 * copy is what actually persists (`PATCH /api/me`, AUTH stream) and wins on load.
 *
 * First paint: `public/theme-boot.js` runs as a blocking classic script in
 * `<head>` and copies the resolved theme id from the keys written by
 * `storeResolvedThemes` below. Keep those key names in sync with that file — it
 * cannot import this module.
 */
import type { ThemeMode } from "../../shared/types";

export const THEME_MODES: readonly ThemeMode[] = ["system", "light", "dark"];

export const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/** Device cache read by `theme-boot.js` before the app module runs. */
export const MODE_STORAGE_KEY = "browntown.theme-mode";
/** Resolved light half of the active pair, for `theme-boot.js`. */
export const THEME_LIGHT_KEY = "browntown.theme-light";
/** Resolved dark half of the active pair, for `theme-boot.js`. */
export const THEME_DARK_KEY = "browntown.theme-dark";
/** The chosen pair, by `ThemePair.key`. */
export const PAIR_STORAGE_KEY = "browntown.theme-pair";
/** The last handle that signed in on this device (`FR-2`: nothing else is kept). */
export const HANDLE_STORAGE_KEY = "browntown.handle";

const DARK_QUERY = "(prefers-color-scheme: dark)";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

/** Which half of the palette pair applies for this mode. */
export function resolveMode(mode: ThemeMode, systemPrefersDark: boolean): "light" | "dark" {
  return mode === "system" ? (systemPrefersDark ? "dark" : "light") : mode;
}

export function prefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return true;
  return window.matchMedia(DARK_QUERY).matches;
}

export function readStoredMode(): ThemeMode {
  if (typeof localStorage === "undefined") return "system";
  const raw = localStorage.getItem(MODE_STORAGE_KEY);
  return isThemeMode(raw) ? raw : "system";
}

export function storeMode(mode: ThemeMode): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(MODE_STORAGE_KEY, mode);
}

/**
 * Writes the concrete theme ids the boot script needs. `system` is resolved at
 * boot time, so both halves are stored and the OS preference decides.
 */
export function storeResolvedThemes(light: string, dark: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(THEME_LIGHT_KEY, light);
  localStorage.setItem(THEME_DARK_KEY, dark);
}

/** Calls back whenever the OS switches between light and dark. */
export function watchSystemPrefersDark(callback: (dark: boolean) => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(DARK_QUERY);
  const listener = (event: MediaQueryListEvent) => callback(event.matches);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
