// eslint 9 flat config — mirrors apps/mobile/eslint.config.js's defineConfig shape.
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  tseslint.configs.recommended,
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
    ignores: ["dist/**"],
  },
]);
