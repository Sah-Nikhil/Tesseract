import { test as base, expect, type Locator, type Page } from "@playwright/test";
import type { MockControls } from "../../src/mock/tauri";

/**
 * What every browser spec starts from: a pinned clock, a theme and a main view set before the app
 * boots, and a check at the end that the app didn't crash or ask for something the mock can't answer.
 */

/** The wall clock every spec renders against. `src/mock/vault.ts` states its timestamps relative to it. */
export const FIXED_NOW = new Date("2026-09-15T12:00:00Z");

interface Options {
  theme: "dark" | "light";
  /** The view the app opens on, and the only one of the two in the rail. */
  mainView: "inbox" | "graph";
  /** Set by the rare test that breaks the app on purpose. */
  appErrors: "none" | "expected";
}

export const test = base.extend<Options>({
  theme: ["dark", { option: true }],
  mainView: ["inbox", { option: true }],
  appErrors: ["none", { option: true }],
  page: async ({ page, theme, mainView, appErrors }, run) => {
    const crashes: string[] = [];
    page.on("pageerror", (e) => crashes.push(e.message));
    // React hands a crash to the error boundary, not to the window, so it never is a page error.
    page.on("console", (m) => {
      if (m.text().startsWith("[ErrorBoundary]")) crashes.push(m.text().slice(0, 300));
    });
    await page.clock.setFixedTime(FIXED_NOW);
    await page.addInitScript(
      ([theme, main]) => {
        // The key `index.html`'s no-flash script reads, and the mock's settings start from.
        window.localStorage.setItem("tesseract-theme", theme);
        window.localStorage.setItem("tesseract-mock-main-view", main);
      },
      [theme, mainView] as const,
    );
    await run(page);
    if (appErrors === "expected") return;
    expect(crashes, "the app crashed").toEqual([]);
    expect(await unhandledCommands(page), "commands `src/mock/tauri.ts` has no answer for").toEqual([]);
  },
});

// --- The mock --------------------------------------------------------------------------------

/**
 * Run `set` on the mock before the app sends its first command, for a state the fixture Vault
 * can't show: first run, an empty Vault, a command that fails from the start.
 */
export async function beforeBoot<A>(page: Page, set: (mock: MockControls, arg: A) => unknown, arg?: A) {
  await page.addInitScript(
    `(window.__tesseract_mock_boot ??= []).push((mock) => void (${set.toString()})(mock, ${JSON.stringify(arg) ?? "undefined"}));`,
  );
}

/** Run `fn` on the page's mock now. */
export async function withMock<R, A>(page: Page, fn: (mock: MockControls, arg: A) => R, arg?: A): Promise<Awaited<R>> {
  const mock = await page.evaluateHandle(() => (window as unknown as { __tesseract_mock: MockControls }).__tesseract_mock);
  return (await mock.evaluate(fn as never, arg as never));
}

/** The arguments of every `command` the app has sent so far, in order. */
export const sent = (page: Page, command: string): Promise<Record<string, unknown>[]> =>
  withMock(page, (mock, command) => mock.sent.filter((s) => s.cmd === command).map((s) => s.args), command);

interface Gate {
  waiting: (() => void)[];
  held: number;
  open: boolean;
}

/**
 * Hold a command back until `release`, so an order of events a test is about can't depend on how
 * fast the machine is.
 *
 * - `until: "arrival"` (the default): it reaches the Vault only at the release, and meets what is stored then.
 * - `until: "answer"`: it runs at once and only its answer is late.
 * - `only`: how many calls to hold; the rest go straight through. `id`: only this Object's.
 */
export async function hold(page: Page, command: string, opts: { until?: "arrival" | "answer"; only?: number; id?: string } = {}) {
  const gate = await page.evaluateHandle((): Gate => ({ waiting: [], held: 0, open: false }));
  const mock = await page.evaluateHandle(() => (window as unknown as { __tesseract_mock: MockControls }).__tesseract_mock);
  await page.evaluate(
    ({ mock, gate, command, until, only, id }) => {
      const real = mock.getCommand(command)!;
      const run = (args: Record<string, unknown>): (() => unknown) => {
        try {
          const out = structuredClone(real(args)); // the row as it is now, not as it is when released
          return () => out;
        } catch (e) {
          return () => {
            throw e;
          };
        }
      };
      mock.setCommand(command, (args) => {
        if (gate.open || gate.held >= (only ?? Infinity) || (id && (args.id ?? args.drawingId) !== id)) return real(args);
        gate.held++;
        const answer = until === "answer" ? run(args) : () => real(args);
        return new Promise((resolve, reject) =>
          gate.waiting.push(() => {
            try {
              resolve(answer());
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          }),
        );
      });
    },
    { mock, gate, command, ...opts },
  );
  return {
    /** Wait until `n` calls are held. */
    reached: (n = 1) => expect.poll(() => gate.evaluate((g) => g.held), `${command} held`).toBeGreaterThanOrEqual(n),
    release: () =>
      gate.evaluate((g) => {
        g.open = true;
        for (const go of g.waiting.splice(0)) go();
      }),
  };
}

/** Make a command fail until `heal`. */
export async function fail(page: Page, command: string, why = "disk full") {
  await withMock(
    page,
    (mock, [command, why]) => {
      const w = window as unknown as { __healthy?: Record<string, unknown> };
      (w.__healthy ??= {})[command] ??= mock.getCommand(command);
      mock.setCommand(command, () => {
        throw new Error(why);
      });
    },
    [command, why] as const,
  );
  return {
    heal: () =>
      withMock(
        page,
        (mock, command) => mock.setCommand(command, (window as unknown as { __healthy: Record<string, never> }).__healthy[command]),
        command,
      ),
  };
}

/** Fire a Tauri event at the page, for the surfaces only an event can reach. */
export const emit = (page: Page, event: string, payload: unknown) =>
  withMock(page, (mock, [event, payload]) => mock.emit(event, payload), [event, payload] as const);

/**
 * Every command the app sent that the mock has no entry for. Such a command answers `null`, and a
 * screen that got `null` draws an empty state that looks deliberate. Checked after every test.
 */
const unhandledCommands = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __tesseract_mock?: MockControls }).__tesseract_mock?.unhandled() ?? []);

// --- Time ------------------------------------------------------------------------------------

/**
 * Let `ms` of the page's timers run at once: a debounce, an autosave, a timeout. It moves
 * `setTimeout`, `setInterval` and animation frames, the mock's delayed answers included, but not CSS
 * transitions, and `Date.now()` stays pinned. To wait for something to *happen*, assert it instead.
 */
export const pass = (page: Page, ms: number) => page.clock.runFor(ms);

// --- Getting around --------------------------------------------------------------------------

/**
 * A rail entry, by the caption under its icon. Not by accessible name: Insights carries a count
 * inside the button, so its name changes with the data.
 */
export const railButton = (page: Page, caption: string) =>
  page.locator("nav").first().getByRole("button").filter({ hasText: caption }).first();

/** Open the app and wait for the rail, which is drawn only once `vault_status` has answered. */
export async function open(page: Page) {
  await page.goto("/");
  await railButton(page, "Settings").waitFor();
}

/** Click a rail entry by its caption. */
export async function rail(page: Page, caption: string) {
  await railButton(page, caption).click();
}

/** Open a page of Settings by its name in the sidebar. */
export async function settings(page: Page, pane: string) {
  await rail(page, "Settings");
  await page.locator("nav").nth(1).getByRole("button", { name: pane, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: pane })).toBeVisible();
}

export const boardCard = (page: Page, text: string) => page.locator(".board-card").filter({ hasText: text }).first();

/** Open the app on a canvas that has framed its cards, so nothing moves under the next click. */
export async function openBoard(page: Page) {
  await open(page);
  await fitted(page);
}
/** The open canvas has its cards and the one fit it does on arrival is over. */
export async function fitted(page: Page) {
  await page.locator(".board-card").first().waitFor();
  await pass(page, 600);
}

/** Open a card's Inspector from its menu. */
export async function inspect(page: Page, text: string) {
  await boardCard(page, text).click({ button: "right", position: { x: 20, y: 12 } });
  await page.getByText("Inspector", { exact: true }).first().click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toBeVisible();
  return inspector;
}

/** Ctrl+K, a query, and the results screen. */
export async function searchFor(page: Page, query: string) {
  await page.keyboard.press("Control+k");
  const field = page.getByPlaceholder("Search your Vault…");
  await field.fill(query);
  await field.press("Enter");
  await expect(page.getByText(/^\d+ results? for/)).toBeVisible();
}

/** A picture to look at, in `screenshots/desktop/`. It is compared with nothing: what must be true needs an `expect`. */
export const shot = (page: Page, name: string) =>
  page.screenshot({ path: `../../screenshots/desktop/${name}.png`, animations: "disabled", caret: "hide" });

/** Every animation inside `target` is over, so its box is the one a person sees. */
export const settled = (target: Locator) =>
  target.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))).then(() => undefined));

export { expect, type Page } from "@playwright/test";
