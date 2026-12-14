import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

/** The server the dev client talks to (see `npm run dev:server`). */
const API_TARGET = "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [vue()],
  // PWA assets live with the client: `src/client/public` is served at `/` in dev
  // and copied into `dist/client` on build, so `COPY src` in the Dockerfile
  // already carries `/manifest.webmanifest`, `/sw.js`, `/theme-boot.js`, `/icons`.
  publicDir: "src/client/public",
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: API_TARGET, changeOrigin: false },
      // Media and health are served by the same Node process in production;
      // in dev they must be proxied too or images and probes 404.
      "/media": { target: API_TARGET, changeOrigin: false },
      "/healthz": { target: API_TARGET, changeOrigin: false },
      "/ws": { target: API_TARGET, ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: false,
  },
});
