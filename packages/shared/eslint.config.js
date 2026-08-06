// eslint 9 flat config — mirrors apps/mobile/eslint.config.js's defineConfig shape.
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  // 2026-08-06: upgraded from `recommended` to `recommendedTypeChecked`. The
  // non-type-checked set can't see a promise at all, so it never had an opinion on
  // a floating `await`-less call or an `any` flowing out of a JSON parse — the two
  // failure shapes that actually hide in this codebase. Costs a slower lint run
  // (eslint now builds a TS program) and requires the parserOptions below.
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // `projectService` rather than an explicit `project` path: it resolves each
        // file to the nearest tsconfig itself, which is what keeps this file working
        // if the package ever gains a second one.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      // Same underscore-prefix convention as apps/desktop/eslint.config.js —
      // kept in sync even though shared has no current violations.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // This config file is JS and sits outside `include`, so no TS program covers it —
    // the type-aware rules would error on the file that turns them on.
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    ignores: ["dist/**"],
  },
]);
