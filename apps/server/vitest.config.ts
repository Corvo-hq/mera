import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"], env: { CORVO_DATA_DIR: "data/test", CORVO_SECRET: "test-secret" } } });
