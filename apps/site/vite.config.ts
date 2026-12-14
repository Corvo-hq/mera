import { defineConfig } from "vite";

// The marketing site: plain HTML + a little TypeScript, built to static files (no server needed).
export default defineConfig({
  build: { outDir: "dist" },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
} as never);
