import { defineConfig, devices } from "@playwright/test";

/**
 * The desktop visual layer: the React UI in the ordinary Vite dev server with the
 * Tauri bridge mocked (`src/mock/`), photographed surface by surface.
 *
 * It cannot catch a bug where the UI is right and the Rust behind it is wrong —
 * fixture data always renders beautifully. That exposure is accepted here and
 * answered by `cargo test --lib` on the real serialised output, and by
 * `docs/records/user_test.md` on the real app.
 *
 * **The baselines are gitignored** (see .gitignore § Screenshots), so `toHaveScreenshot`
 * writes on the first run of any working copy and only ever compares within one. That
 * makes this a generator of screenshots plus a smoke test that every surface mounts,
 * not a cross-machine regression gate. Committing `screenshots/` is the one change that
 * would turn it into one — nothing else here would have to move.
 */
export default defineConfig({
  testDir: "./tests/visual",
  // Out of the app and into the repo root: these are artifacts of the whole project,
  // not source belonging to `apps/desktop`, and the mobile set has no app directory it
  // could sensibly live under at all. Relative paths here resolve against this config's
  // own directory.
  snapshotPathTemplate: "../../screenshots/desktop/{arg}{ext}",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:1420",
    // Screenshot diffs are only useful if the renderer is deterministic. The app's
    // own theme is read from localStorage before React boots (index.html's no-flash
    // script), so `tests/visual/fixtures.ts` writes that key rather than relying on
    // this — this is what the browser reports to `prefers-color-scheme`.
    colorScheme: "dark",
    // Dates render through `toLocaleDateString`/`date-fns`. Pin both, or a baseline
    // is a picture of the machine that took it. The clock itself is pinned per page
    // in `tests/visual/fixtures.ts`.
    locale: "en-US",
    timezoneId: "UTC",
  },
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      // Absolute, not a ratio: 1% of this window is 7920 px, which is most of a
      // sidebar. 200px absorbs font rasterisation and nothing structural.
      maxDiffPixels: 200,
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // After the device spread, not before: `Desktop Chrome` carries its own
        // 1280x720, and a baseline taken at that size is a picture of a window shape
        // that does not exist. This is `tauri.conf.json`'s width/height, i.e. the
        // window the app actually opens at — which is the size worth photographing,
        // because a layout that only holds at 1400px wide is a layout nobody has.
        viewport: { width: 1100, height: 720 },
        deviceScaleFactor: 1,
        // v0.48: any Chromium on this machine (Chrome, Brave, Edge), for one without Playwright's own.
        launchOptions: { executablePath: process.env.TESSERACT_TEST_BROWSER || undefined },
      },
    },
  ],
  webServer: {
    command: "bun run dev",
    url: "http://localhost:1420",
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
    // Cold Vite start pulls Excalidraw and TipTap through the optimiser.
    timeout: 180_000,
  },
});
