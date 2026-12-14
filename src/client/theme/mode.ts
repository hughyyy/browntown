/**
 * Light/dark/system mode for the theme switcher (`D-09`, `FR-33`).
 *
 * The mode is cached on the device so the first paint is correct; the account
 * copy is what actually persists (PATCH /api/me, AUTH stream) and wins on load.
 */
import type { ThemeMode } from "../../shared/types";

export const THEME_MODES: readonly ThemeMode[] = ["system", "light", "dark"];

export const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const STORAGE_KEY = "browntown.theme-mode";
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
  const raw = localStorage.getItem(STORAGE_KEY);
  return isThemeMode(raw) ? raw : "system";
}

export function storeMode(mode: ThemeMode): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, mode);
}

/** Calls back whenever the OS switches between light and dark. */
export function watchSystemPrefersDark(callback: (dark: boolean) => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(DARK_QUERY);
  const listener = (event: MediaQueryListEvent) => callback(event.matches);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
