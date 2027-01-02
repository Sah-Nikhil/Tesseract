import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";

// Each checkout gets a port of its own, so a run never photographs another worktree's app. Below
// the ranges Windows hands out to Hyper-V and WSL.
const checkout = fileURLToPath(new URL(".", import.meta.url)).toLowerCase();
const port = 20_000 + [...checkout].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) % 4_000, 0);
const baseURL = `http://localhost:${port}`;

// One bundle, built once, instead of the dev server: every test opens a fresh page, and the dev
// server answers each one with hundreds of separate modules. It is a *development* bundle, so
// React still mounts twice under StrictMode, which has caught real bugs here.
// `PW_DEV=1` uses the dev server instead, to edit the app and re-run without building.
const outDir = "node_modules/.visual-build";
const command = process.env.PW_DEV
  ? `bunx vite --port ${port} --strictPort`
  : `bunx vite build --mode development --minify false --emptyOutDir --outDir ${outDir} && bunx vite preview --outDir ${outDir} --port ${port} --strictPort`;

/**
 * The desktop's screens in a browser, with the Tauri bridge mocked (`src/mock/`).
 * `docs/ops/visual-tests.md` says what belongs here and what doesn't.
 */
export default defineConfig({
  testDir: "./tests/visual",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    // The app's own theme is the one `tests/visual/fixtures.ts` writes; this is what the browser
    // reports to `prefers-color-scheme`.
    colorScheme: "dark",
    // The same dates on every machine. The clock is pinned per page, in `tests/visual/fixtures.ts`.
    locale: "en-US",
    timezoneId: "UTC",
  },
  expect: {
    // A longer wait costs nothing when a check passes, and GitHub's machines are slow.
    timeout: 10_000,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // After the device spread, which carries its own size. This is the window the app opens at
        // (`tauri.conf.json`).
        viewport: { width: 1100, height: 720 },
        deviceScaleFactor: 1,
      },
    },
  ],
  webServer: {
    command,
    env: { NODE_ENV: "development" },
    url: baseURL,
    reuseExistingServer: false,
    stdout: "ignore",
    timeout: 300_000,
  },
});
