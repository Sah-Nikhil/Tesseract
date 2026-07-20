// eslint 9 flat config — mirrors apps/mobile/eslint.config.js's defineConfig shape.
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default defineConfig([
  tseslint.configs.recommended,
  {
    plugins: { "react-hooks": reactHooks },
    rules: {
      // eslint-plugin-react-hooks v7's own recommended/recommended-latest configs
      // pull in the full React Compiler rule set (purity, immutability, gating,
      // error-boundaries, set-state-in-render, ...) — this app doesn't use the
      // Compiler, so those rules are irrelevant noise. Keep just the two classic
      // hook-correctness rules, which catch real bugs.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    rules: {
      // Repo convention (already relied on by tsc's noUnusedParameters): a
      // leading underscore marks a var/param as intentionally unused. The
      // base rule doesn't know that convention by default.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    ignores: ["dist/**", "src-tauri/**", "src/components/ui/**"],
  },
]);
