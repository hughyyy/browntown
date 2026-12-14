/**
 * PWA registration (`D-32`, `FR-35`). Production only: in dev the worker would
 * cache Vite's module graph and hide live updates.
 *
 * The worker itself is `src/client/public/sw.js` (served at `/sw.js`, scope `/`)
 * and caches the app shell only — never `/api`, never `/media`, never `/ws`.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error: unknown) => {
      console.warn("Service worker registration failed.", error);
    });
  });
}
