import { defineConfig } from "vitest/config";

export default defineConfig({
  // The page's build-time constant (packages/web/vite.config.ts).
  define: { __APP_VERSION__: JSON.stringify("0.1.0-test") },
  test: {
    include: ["packages/*/test/**/*.test.{ts,tsx}", "scripts/test/**/*.test.ts"],
    globalSetup: ["packages/indexer/test/global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
