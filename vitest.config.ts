import { defineConfig } from "vitest/config";
import { poCatalogPlugin } from "./scripts/lib/i18n.mjs";

export default defineConfig({
  // The page loads po/*.po as compiled catalogs (§12a).
  plugins: [poCatalogPlugin()],
  // The page's build-time constants (packages/web/vite.config.ts).
  define: {
    __APP_VERSION__: JSON.stringify("0.1.0-test"),
    __PROJECT_URL__: JSON.stringify("https://github.com/me/fork"),
  },
  test: {
    include: ["packages/*/test/**/*.test.{ts,tsx}", "scripts/test/**/*.test.ts"],
    globalSetup: ["packages/indexer/test/global-setup.ts", "packages/gateway/test/global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
