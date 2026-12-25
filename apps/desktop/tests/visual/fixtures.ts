import { test as base, type Page } from "@playwright/test";

/**
 * What every visual spec starts from.
 *
 * Two things have to be true before the app boots, and both are set here rather than
 * per spec, because a spec that forgets either produces a baseline nobody can
 * reproduce: the clock is pinned, and the theme is written to the key `index.html`'s
 * no-flash script reads.
 */

/**
 * The wall clock every spec renders against.
 *
 * `src/mock/vault.ts` states its timestamps as absolute constants relative to this
 * value, so a row that should read "40 minutes ago" does, on any day. `setFixedTime`
 * pins `Date` and leaves timers alone — `clock.install` would stop React Query's
 * intervals and the debounces the Search screen depends on.
 */
export const FIXED_NOW = new Date("2026-09-15T12:00:00Z");

/** The key `src/lib/theme.ts` mirrors config.json into, read before the bundle runs. */
const THEME_KEY = "tesseract-theme";

export const test = base.extend<{ theme: "dark" | "light"; mainView: "inbox" | "graph" }>({
  theme: ["dark", { option: true }],
  /** v0.42.1: the view the app opens on, and the only one of the two in the rail. */
  mainView: ["inbox", { option: true }],
  page: async ({ page, theme, mainView }, run) => {
    await page.clock.setFixedTime(FIXED_NOW);
    await page.addInitScript(
      ([key, value, main]) => {
        window.localStorage.setItem(key, value);
        window.localStorage.setItem("tesseract-mock-main-view", main);
      },
      [THEME_KEY, theme, mainView] as const,
    );
    await run(page);
  },
});

/**
 * A rail entry, by the caption under its icon.
 *
 * Not `getByRole("button", { name })`: the Insights button carries a count badge
 * *inside* the button, so its accessible name is "Insights 5" and changes with the
 * fixture data. Not `getByTitle` either, for the same reason — v0.30 D5 made that
 * one badge carry failures as well, so the title reads "Insights — 1 background job
 * failed" whenever one has. `hasText` is the one that survives both. (Before v0.30
 * the gear carried the second badge and the same two caveats applied to it; it no
 * longer does.)
 */
export const railButton = (page: Page, caption: string) =>
  page.locator("nav").first().getByRole("button").filter({ hasText: caption }).first();

/**
 * Open the app and wait for the rail, which is the last thing to mount: it renders
 * only once `vault_status` has resolved, so its presence means the fixture Vault is
 * in hand and `Loading…` is gone.
 */
export async function open(page: Page) {
  const threw: string[] = [];
  const onError = (e: Error) => threw.push(e.message);
  page.on("pageerror", onError);
  await page.goto("/");
  try {
    await railButton(page, "Settings").waitFor({ timeout: 12_000 });
  } catch (e) {
    // Now and then, out of hundreds of starts, the page stays blank with no error, most likely because one
    // of the dev server's many modules failed to load. That is not the app, so it is loaded once more. An
    // app that threw, or that drew anything else, fails here.
    const blank = await page.evaluate(() => document.getElementById("root")?.childElementCount === 0);
    if (!blank || threw.length > 0) throw threw.length > 0 ? new Error(`The app threw: ${threw.join("; ")}`) : e;
    await page.reload();
    await railButton(page, "Settings").waitFor();
  }
  page.off("pageerror", onError);
}

/** Click a rail entry by its caption. */
export async function rail(page: Page, caption: string) {
  await railButton(page, caption).click();
}

/**
 * Every command the app issued that `src/mock/tauri.ts` has no entry for.
 *
 * An unrouted command resolves `null`, and a screen that got `null` renders an empty
 * state that looks deliberate — so a missing handler is invisible in a screenshot.
 * Asserting this is empty is the only thing keeping the mock in step with
 * `lib/api.ts` as commands are added.
 */
export async function unhandledCommands(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __tesseract_mock: { unhandled: () => string[] } }).__tesseract_mock.unhandled(),
  );
}

/** Fire a Tauri event at the page, for the surfaces only an event can reach. */
export async function emit(page: Page, event: string, payload: unknown) {
  await page.evaluate(
    ({ event: e, payload: p }: { event: string; payload: unknown }) =>
      (
        window as unknown as {
          __tesseract_mock: { emit: (e: string, p: unknown) => void };
        }
      ).__tesseract_mock.emit(e, p),
    { event, payload },
  );
}

export { expect, type Page } from "@playwright/test";
