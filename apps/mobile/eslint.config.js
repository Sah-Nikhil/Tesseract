// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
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
