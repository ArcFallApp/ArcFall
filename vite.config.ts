/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src")
    }
  },
  // Pre-bundle every runtime dependency up front. On a cold cache (first `dev:tauri` / `dev`
  // run, or after a lockfile change) vite's import scan missed these and discovered them while
  // the page was loading; the resulting re-optimization served react / react-dom/client with
  // mismatched `?v=` hashes and the window stayed blank until a manual reload.
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "framer-motion",
      "lucide-react",
      "zod",
      "zustand"
    ]
  },
  build: {
    outDir: "dist",
    // Off: the built files are embedded in the exe, and maps would ship the full sources with
    // it. The dev server serves its own maps regardless.
    sourcemap: false
  },
  server: {
    port: 5173,
    strictPort: true
  },
  test: {
    // The installer UI has its own config (installer/vite.config.ts).
    exclude: ["**/node_modules/**", "**/dist/**", "installer/**", ".claude/**"]
  }
});
