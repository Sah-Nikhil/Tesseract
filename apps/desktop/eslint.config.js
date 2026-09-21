// eslint 9 flat config — mirrors apps/mobile/eslint.config.js's defineConfig shape.
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default defineConfig([
  // 2026-08-06: upgraded from `recommended` to `recommendedTypeChecked`. The
  // non-type-checked set cannot see a promise at all, so nothing in this app ever
  // checked that an async call was awaited or that a value crossing an `any`
  // boundary was what the caller assumed — the two shapes that hide in a codebase
  // this async-heavy. Costs a slower lint (eslint builds a TS program) and needs
  // the parserOptions below.
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // `projectService` rather than a hardcoded `project` path: it resolves each
        // file to its nearest tsconfig, which matters here because `tsconfig.json`
        // references `tsconfig.node.json` and the two cover different files.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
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
      // `onClick={async () => …}` is the idiom this whole app is written in, and
      // React genuinely discards a handler's return value — there is no bug to
      // find. Turning the check off for JSX **attributes only** keeps it where it
      // still catches something real: an async function handed to something that
      // does care what it returns (`arguments`, `returns`, `variables` all stay on,
      // and that is what flagged the `window.addEventListener("paste", …)` in
      // App.tsx, which was a genuine unhandled-rejection path).
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    // This config file is JS and outside `include`, so no TS program covers it —
    // the type-aware rules would error on the file that switches them on.
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // The visual specs and playwright.config.ts. `projectService` resolves a file to
    // its nearest tsconfig, and the nearest one here is `tsconfig.json`, whose
    // `include` is `["src"]` — so every file under `tests/` came back "not found by
    // the project service", which is a parse error, not a lint failure, and takes the
    // whole file with it. Naming the project explicitly is what covers them.
    files: ["tests/**/*.ts", "playwright.config.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ["./tsconfig.test.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    ignores: ["dist/**", "src-tauri/**", "src/components/ui/**"],
  },
]);
