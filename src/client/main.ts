import { createApp } from "vue";
import "vuedemonde/theme.css";
// vuedemonde@0.2.1 ships 16 of the 24 themes; this fills the gap for the switcher.
import "./styles/vuedemonde-themes.css";
import "./styles/base.css";
import App from "./App.vue";
import { router } from "./router";
import { useTheme } from "./theme/useTheme";

// Apply the stored theme before mounting so the first paint is not white.
useTheme();

createApp(App).use(router).mount("#app");
