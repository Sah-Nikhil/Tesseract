// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    // Type-aware promise rules, added 2026-08-06 after the same upgrade on
    // apps/desktop. Scoped to `src/**` TS because these need a TS program.
    //
    // Enabled by NAME rather than by spreading `tseslint.configs.recommendedTypeChecked`:
    // eslint-config-expo already registers the `@typescript-eslint` plugin, and
    // layering tseslint's own config on top fails with "Cannot redefine plugin".
    //
    // Worth the setup — the first run found `pairing-gate.tsx` hanging the app's
    // first screen on a spinner forever if SecureStore threw, which no test could
    // have caught (that file imports native modules and is outside jest by policy).
    files: ["src/**/*.ts", "src/**/*.tsx"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: __dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      // Same JSX-attribute exemption as desktop, same reason: React discards a
      // handler's return, so `onPress={async () => …}` is not a bug. The other
      // `checksVoidReturn` categories stay on.
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/require-await": "error",
    },
  },
  {
    ignores: ["dist/*"],
  },
  {
    // useColorScheme.web.ts is Expo's stock hydration-safe pattern (a
    // client-only "has this mounted on the client yet" guard for static
    // rendering) — eslint-config-expo pulls in eslint-plugin-react-hooks v7's
    // set-state-in-effect rule, which flags this textbook idiom as a false
    // positive. Web is also not a shipped platform for this app (Android-only,
    // ADR-0011), so this file only matters if web support is ever revisited.
    files: ["src/hooks/use-color-scheme.web.ts"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
]);
