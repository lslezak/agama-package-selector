// ESLint (SPECIFICATION.md §8.1): TypeScript rules for all packages, React hooks rules for the page.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/", "**/e2e-dist/", "sources/", "spikes/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    files: ["packages/web/**/*.{ts,tsx}", "packages/ui-extension/**/*.tsx"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: [
      "**/*.mjs",
      "packages/indexer/**",
      "packages/gateway/**",
      "packages/web/e2e/**",
      "packages/*/test/**",
      "scripts/**",
      "*.config.ts",
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["packages/web/src/**", "packages/ui-extension/src/**"],
    languageOptions: { globals: globals.browser },
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
);
