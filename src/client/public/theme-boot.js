/*
 * First-paint theme (`FR-33`, `D-09`).
 *
 * A blocking classic script in <head>: it runs before the app module and before
 * the first paint, so the correct palette is on <html> immediately. It knows no
 * theme ids — it only copies the keys `theme/useTheme.ts` writes on every apply,
 * and resolves `system` against the OS preference at this instant.
 *
 * The default in index.html (`data-theme="dark"`) stands when nothing is stored.
 */
(function () {
  try {
    var mode = localStorage.getItem("browntown.theme-mode") || "system";
    // First visit: the default pair is the library's own `dark`/`light`, so a
    // light OS never sees a dark first frame.
    var light = localStorage.getItem("browntown.theme-light") || "light";
    var dark = localStorage.getItem("browntown.theme-dark") || "dark";
    var wantsDark =
      mode === "dark" ||
      (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    var root = document.documentElement;
    root.dataset.theme = wantsDark ? dark : light;
    root.style.colorScheme = wantsDark ? "dark" : "light";
  } catch (error) {
    /* Private mode with storage disabled: the default theme stays. */
  }
})();
