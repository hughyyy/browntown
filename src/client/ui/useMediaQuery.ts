/**
 * The one responsive breakpoint the shell cares about (`FR-32`): at or below
 * 900 px the three panes become a one-pane stack. CSS uses the same number in
 * `layout/AppShell.vue`; this is the JS half (back affordance, pane switching).
 */
import { onScopeDispose, readonly, ref } from "vue";

export const NARROW_QUERY = "(max-width: 899.98px)";

export function useMediaQuery(query: string) {
  const matches = ref(false);
  if (typeof window === "undefined" || !window.matchMedia) return readonly(matches);

  const list = window.matchMedia(query);
  matches.value = list.matches;
  const listener = (event: MediaQueryListEvent) => {
    matches.value = event.matches;
  };
  list.addEventListener("change", listener);
  onScopeDispose(() => list.removeEventListener("change", listener));
  return readonly(matches);
}
