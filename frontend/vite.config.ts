/// <reference types="vitest" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";

/**
 * Modes:
 *  npm run dev      → http://localhost:5173, this computer only (camera works on localhost).
 *  npm run dev:lan  → https://<this-computer-ip>:5173 for phones on the same Wi-Fi.
 *                     Uses a self-signed certificate because browsers only allow the
 *                     camera on HTTPS pages (or localhost). The phone shows a warning
 *                     the first time; accept it to continue.
 * In both modes the browser calls /api on the same address and Vite forwards it to the
 * backend on this computer, so the backend never needs to be exposed to the network.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backend = env.VITE_BACKEND_URL || "http://127.0.0.1:8000";
  const lan = mode === "lan";
  return {
    plugins: [react(), ...(lan ? [basicSsl({ name: "field-attendance-lan" })] : [])],
    server: {
      port: 5173,
      strictPort: true,
      host: lan ? "0.0.0.0" : "localhost",
      proxy: { "/api": { target: backend, changeOrigin: true } },
    },
    build: {
      // Never inline fonts as data: URIs; the production Content-Security-Policy only allows
      // fonts from the site itself (font-src 'self').
      assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    },
    preview: {
      port: 4173,
      proxy: { "/api": { target: backend, changeOrigin: true } },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: "./src/test/setup.ts",
      css: false,
      include: ["src/**/*.test.{ts,tsx}"],
    },
  };
});
