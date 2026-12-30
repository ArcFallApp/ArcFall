/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "..");

// The installer UI. Shared pieces (logo, hero image, fonts) are imported from the app's own
// sources through the `@app` alias; nothing is copied.
export default defineConfig({
  root: path.resolve(__dirname, "ui"),
  plugins: [react()],
  resolve: {
    alias: {
      "@app": path.resolve(repoRoot, "src"),
      "@assets": path.resolve(repoRoot, "assets")
    }
  },
  css: {
    postcss: __dirname
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    sourcemap: false
  },
  server: {
    port: 5174,
    strictPort: true,
    fs: { allow: [repoRoot] }
  },
  test: {
    root: __dirname,
    include: ["ui/**/*.test.{ts,tsx}"],
    environment: "jsdom"
  }
});
