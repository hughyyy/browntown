import { createApp } from "vue";
import "vuedemonde/theme.css";
// vuedemonde@0.2.1 ships 16 of the 24 themes; this fills the gap for the switcher.
import "./styles/vuedemonde-themes.css";
import "./styles/base.css";
import App from "./App.vue";
import { registerServiceWorker } from "./pwa/register";
import { router } from "./router";
import { useTheme } from "./theme/useTheme";

// Applies the stored theme before mounting. `public/theme-boot.js` has already
// painted the resolved theme from the same keys; this keeps `system` live.
useTheme();

createApp(App).use(router).mount("#app");

registerServiceWorker();
