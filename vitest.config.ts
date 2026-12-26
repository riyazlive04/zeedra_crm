import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // `server-only` throws outside React Server Components; tests run server code directly.
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Throwaway SQLite database (prisma/test.db) for tests that need one; never the dev database.
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/after-setup.ts"],
    // TEST_DB: a file name per run, so shards can run at the same time (TEST_DB=test-1.db vitest run --shard=1/3).
    env: { DATABASE_URL: `file:./${process.env.TEST_DB ?? "test.db"}` },
    fileParallelism: false,
  },
});
