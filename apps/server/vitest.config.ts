import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"], env: { MERA_DATA_DIR: "data/test", MERA_SECRET: "test-secret" } } });
