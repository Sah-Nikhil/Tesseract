import { beforeBoot, expect, fail, hold, open, pass, railButton, settings, shot, test, withMock, type Page } from "./fixtures";

/** First run, the way into the app, and the tour in Settings. */

interface Folder {
  /** What the chosen folder holds already, if it is a Vault. */
  existing?: unknown;
  /** Why making the Vault fails. */
  refused?: string;
  /** Free space where the models would go. */
  free?: number;
}

/** An app without a Vault until `choose_vault`. */
async function firstRun(page: Page, folder: Folder = {}) {
  await beforeBoot(
    page,
    (mock, { existing, refused, free }) => {
      let made: { mainView: unknown } | null = null;
      const settings = mock.getCommand("get_settings")!;
      mock.setCommand("get_settings", (a) => {
        if (!made) throw new Error("vault not initialized"); // as Rust says before there is a Vault
        return { ...(settings(a) as object), ...made };
      });
      mock.setCommand("vault_status", () => made !== null);
      mock.setCommand("inspect_vault", () => existing ?? null);
      mock.setCommand("choose_vault", ({ mainView }) => {
        if (refused) throw new Error(refused);
        made = { mainView };
        return null;
      });
      if (free !== undefined) mock.setCommand("ai_setup_estimate", () => ({ pending: true, remainingBytes: 6.4e9, neededBytes: 6.8e9, freeBytes: free }));
    },
    folder,
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome to Tesseract" })).toBeVisible();
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const go = (page: Page, name: string) => button(page, name).click();
const heading = (page: Page, name: string) => expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
const pick = (page: Page, view: "Board" | "Map") => page.getByRole("radio", { name: view }).check({ force: true });
const download = (page: Page) => page.getByRole("switch", { name: "Download the AI models now" });
const entering = (page: Page) => page.locator("[data-entering]");

const toMemos = async (page: Page, view: "Board" | "Map" = "Board") => {
  await go(page, "Continue");
  await go(page, "Skip tour");
  await heading(page, "How do you like to work?");
  await pick(page, view);
  await go(page, "Continue");
  await heading(page, "How do you talk?");
};
const toShop = async (page: Page, view?: "Board" | "Map") => {
  await toMemos(page, view);
  await go(page, "Continue");
  await heading(page, "Let’s set up shop");
};
const toDone = async (page: Page, view?: "Board" | "Map") => {
  await toShop(page, view);
  await go(page, "Continue");
  await heading(page, "You’re all set");
};
/** What setup told Rust to do, in order. */
const done = (page: Page) =>
  withMock(page, (mock) =>
    mock.sent
      .filter((s) => ["choose_vault", "update_settings", "start_ai_setup"].includes(s.cmd))
      .map((s) => [s.cmd, s.cmd === "update_settings" ? s.args.patch : s.args]),
  );
const VAULT = "C:\\Users\\you\\TesseractVault";

test("a new Vault gets every answer, the models inside it and the download; going back keeps them", async ({ page }) => {
  await firstRun(page);
  await shot(page, "onboarding-welcome");
  await toMemos(page);
  const [english, hindi] = ["English", "Hindi"].map((name) => page.getByRole("checkbox", { name }));
  const slider = page.getByRole("slider", { name: "AI on your voice memos" });
  await english.click(); // the last one stays
  await expect(english).toBeChecked();
  await hindi.click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Balanced");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await shot(page, "onboarding-memos");
  await go(page, "Continue");
  await expect(page.getByText(`${VAULT}\\ai`)).toBeVisible();
  await expect(page.getByText("1.4 GB, in the background")).toBeVisible(); // with the Hindi model
  await shot(page, "onboarding-shop");
  await go(page, "Continue");
  await go(page, "Back");
  await go(page, "Back");
  await expect(hindi).toBeChecked();
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await go(page, "Back");
  await expect(page.getByRole("radio", { name: "Board" })).toBeChecked();
  for (let i = 0; i < 3; i++) await go(page, "Continue");
  expect(await done(page)).toEqual([]); // nothing is made before the last button
  await go(page, "Open Tesseract");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  await page.mouse.click(300, 300); // skips the rest
  await expect(entering(page)).toHaveCount(0);
  expect(await done(page)).toEqual([
    ["choose_vault", { path: VAULT, aiDir: `${VAULT}\\ai`, mainView: "inbox" }],
    ["update_settings", { speechLanguages: ["en", "hi"], memoCleanup: "accurate", closeToTray: false, startMinimized: false, closeToTrayPromptShown: true }],
    ["start_ai_setup", {}],
  ]);
});

test("an existing Vault shows what it has, and keeps what nobody changed", async ({ page }) => {
  await firstRun(page, { existing: { aiDir: "E:\\models", speechLanguages: ["hi"], memoCleanup: "accurate", keepRunning: true } });
  await toShop(page);
  await expect(page.getByRole("radio", { name: "Another folder…" })).toBeChecked();
  await expect(page.getByText("E:\\models")).toBeVisible();
  await go(page, "Back");
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuetext", "Accurate");
  await expect(page.getByRole("checkbox", { name: "Hindi" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "English" })).not.toBeChecked();
  await go(page, "Continue");
  await go(page, "Continue");
  await expect(page.getByRole("switch", { name: "Keep Tesseract always running" })).toBeChecked();
  await go(page, "Open Tesseract");
  await expect.poll(() => done(page)).toContainEqual(["choose_vault", { path: VAULT, aiDir: null, mainView: "inbox" }]);
  await expect.poll(() => done(page)).toContainEqual(["update_settings", { closeToTrayPromptShown: true }]);
});

test("a slow folder holds setup, the last one picked wins, and one that can't be read says so and can be tried again", async ({ page }) => {
  await firstRun(page);
  await toShop(page);
  const choose = async (path: string) => {
    await withMock(page, (mock, path) => mock.setCommand("plugin:dialog|open", () => path), path);
    await go(page, "Change…");
  };
  // Two gates of one call each. A call meets the newest gate first.
  const second = await hold(page, "inspect_vault", { only: 1 });
  const first = await hold(page, "inspect_vault", { only: 1 });
  await choose("X:\\slow");
  await expect(page.getByText("X:\\slow", { exact: true })).toBeVisible();
  await expect(button(page, "Continue")).toBeDisabled();
  await choose("Y:\\fast");
  await expect(page.getByText("Y:\\fast", { exact: true })).toBeVisible();
  await expect(button(page, "Continue")).toBeDisabled();
  await second.release();
  await expect(button(page, "Continue")).toBeEnabled();
  await first.release();
  await pass(page, 500);
  await expect(page.getByText("Y:\\fast\\ai")).toBeVisible();
  await expect(page.getByText(/X:/)).toHaveCount(0);

  const network = await fail(page, "inspect_vault", "The network path was not found.");
  await choose("N:\\gone");
  await expect(page.getByRole("alert")).toContainText("The network path was not found.");
  await expect(page.getByText("Y:\\fast", { exact: true })).toBeVisible(); // still the one before
  await network.heal();
  await go(page, "Try again");
  await expect(page.getByText("N:\\gone", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("without the usual folder there is still a way on", async ({ page }) => {
  await beforeBoot(page, (mock) =>
    mock.setCommand("plugin:path|resolve_directory", (a) => {
      if (a.directory === 21) throw new Error("unknown path"); // the home directory
      return "C:\\AppData";
    }),
  );
  await firstRun(page);
  await toShop(page);
  await expect(page.getByRole("alert")).toContainText("unknown path");
  await expect(button(page, "Continue")).toBeDisabled();
  await withMock(page, (mock) => mock.setCommand("plugin:dialog|open", () => "D:\\Mine"));
  await go(page, "Change…");
  await expect(page.getByText("D:\\Mine", { exact: true })).toBeVisible();
  await expect(button(page, "Continue")).toBeEnabled();
});

test("too little space is said before the Vault is made, and nothing is downloaded", async ({ page }) => {
  await firstRun(page, { free: 2e9 });
  await toShop(page);
  await expect(page.getByText("Needs 6.6 GB free there; 2.0 GB available.")).toBeVisible();
  await expect(download(page)).toBeDisabled();
  await go(page, "Continue");
  await go(page, "Open Tesseract");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  expect((await done(page)).map(([command]) => command)).toEqual(["choose_vault", "update_settings"]);
});

test("an estimate for another folder doesn't stop the download", async ({ page }) => {
  await firstRun(page, { free: 2e9 });
  await toShop(page);
  await expect(download(page)).toBeDisabled();
  await hold(page, "ai_setup_estimate");
  await page.getByRole("radio", { name: "App data folder" }).click();
  await expect(download(page)).toBeChecked();
  await go(page, "Continue");
  await go(page, "Open Tesseract");
  await expect.poll(async () => (await done(page)).map(([command]) => command)).toContain("start_ai_setup");
});

test("a Vault that can't be made says why and keeps the answers", async ({ page }) => {
  await firstRun(page, { refused: "Access is denied. (os error 5)" });
  await toDone(page);
  await go(page, "Open Tesseract");
  await expect(page.getByRole("alert")).toContainText("Access is denied");
  await expect(entering(page)).toHaveCount(0);
  expect((await done(page)).map(([command]) => command)).toEqual(["choose_vault"]);
  await expect(button(page, "Open Tesseract")).toBeEnabled();
});

// --- The way in ---------------------------------------------------------------------------------------

/** Every value of the cover's phase from here on, and every main screen that appears, however briefly. */
const watch = (page: Page, opts: { skipAtFade?: boolean } = {}) =>
  page.evaluateHandle((skip) => {
    const seen = { phases: [] as string[], screens: [] as string[] };
    const add = (list: string[], value: string | null | undefined) => value && list.at(-1) !== value && list.push(value);
    new MutationObserver(() => {
      const phase = document.querySelector("[data-entering]")?.getAttribute("data-entering");
      add(seen.phases, phase);
      if (document.querySelector(".board-toolbar")) add(seen.screens, "inbox");
      if (document.querySelector("[data-testid=graph-screen]")) add(seen.screens, "graph");
      if (skip && phase === "fade") window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-entering"] });
    return seen;
  }, opts.skipAtFade ?? false);
const inert = (page: Page) => page.evaluate(() => document.getElementById("root")!.inert);

test("the way in shows no part of the app until it ends, and a skip while first run still fades holds", async ({ page }) => {
  await firstRun(page);
  await toDone(page);
  const seen = await watch(page);
  await go(page, "Open Tesseract");
  await expect(entering(page)).toHaveAttribute("data-entering", "logo");
  // The app is there, behind something opaque, and takes no keys.
  await expect(page.locator("nav").first()).toBeAttached();
  await expect(entering(page)).toHaveCSS("background-color", /^(?!transparent)(?!.*(, 0\)|\/ 0\))$)/);
  expect(await inert(page)).toBe(true);
  await pass(page, 10_000);
  await expect(entering(page)).toHaveCount(0);
  expect(await inert(page)).toBe(false);
  await expect(page.locator("nav").first()).toBeVisible();
  expect((await seen.jsonValue()).phases.slice(0, 2)).toEqual(["fade", "logo"]);

  await page.evaluate(() => window.sessionStorage.clear());
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome to Tesseract" })).toBeVisible();
  await toDone(page);
  const skipped = await watch(page, { skipAtFade: true });
  await go(page, "Open Tesseract");
  await expect(page.locator("nav").first()).toBeVisible();
  await pass(page, 2000);
  await expect(entering(page)).toHaveCount(0);
  expect((await skipped.jsonValue()).phases).toEqual(["fade", "reveal"]);
});

test("Map opens on the Graph and never draws the Inbox; no view is picked for you; a key skips and doesn't reach the app", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  await go(page, "Skip tour");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(button(page, "Continue")).toBeDisabled();
  await pick(page, "Board");
  await page.keyboard.press("ArrowRight"); // by keyboard too
  await expect(page.getByRole("radio", { name: "Map" })).toBeChecked();
  for (let i = 0; i < 3; i++) await go(page, "Continue");
  await expect(page.getByRole("heading", { level: 1, name: "You’re all set" })).toBeFocused();
  const seen = await watch(page);
  await button(page, "Open Tesseract").press("Enter");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  await page.keyboard.press("Control+n"); // with the Graph as the main view, the create bar
  await expect(entering(page)).toHaveCount(0);
  await expect(page.getByTestId("graph-screen")).toBeVisible();
  await expect(railButton(page, "Graph")).toBeVisible();
  await expect(railButton(page, "Inbox")).toHaveCount(0);
  await pass(page, 500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await seen.jsonValue()).screens).toEqual(["graph"]);
  expect((await done(page))[0]).toEqual(["choose_vault", expect.objectContaining({ mainView: "graph" })]);
});

// --- The tour and the demos -----------------------------------------------------------------------------

test("the demos play by themselves, and let go of the one being tried", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  // The open demo can be reached before it has a button to stop at.
  await page.getByRole("tab", { name: "Capture" }).press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tabpanel")).toBeFocused();
  await page.getByRole("tab", { name: "Capture" }).click();

  await test.step("Capture: a card can be moved, and a Note written", async () => {
    const cards = page.getByTestId("capture-board").locator(".board-card");
    await pass(page, 8000);
    await expect(cards).toHaveCount(4);
    await expect(button(page, "Play again")).toBeVisible();
    const from = (await cards.first().boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + 15);
    await page.mouse.down();
    await page.mouse.move(from.x + 90, from.y + 75, { steps: 5 });
    await page.mouse.up();
    expect(Math.round((await cards.first().boundingBox())!.y - from.y)).toBe(60);
    await page.getByRole("button", { name: /^Note/ }).click();
    await page.getByRole("textbox", { name: "New note" }).fill("My own note");
    await page.keyboard.press("Enter");
    await expect(cards.last()).toContainText("My own note");
    await go(page, "Play again");
    await expect(cards).toHaveCount(3);
  });
  await test.step("Voice memos plays to its end", async () => {
    await page.getByRole("tab", { name: "Voice memos" }).click();
    await pass(page, 9000);
    await expect(button(page, "Play again")).toBeVisible();
  });
  await test.step("Search: the script stops typing over the person", async () => {
    await page.getByRole("tab", { name: "Search" }).click();
    const field = page.getByPlaceholder("Search your Vault…");
    await field.click();
    await field.fill("rice");
    await pass(page, 1500);
    await expect(field).toHaveValue("rice");
    await field.press("Enter");
    await expect(page.locator("article mark")).toHaveText("rice");
  });
  await test.step("Graph: turned by the mouse or the arrow keys, it stays where it was put", async () => {
    await page.getByRole("tab", { name: "Graph" }).click();
    const caption = page.getByRole("status");
    await expect(caption).toContainText("Drag to turn");
    const drawing = page.getByTestId("tour-graph").locator("canvas").first();
    const look = () => drawing.evaluate((c: HTMLCanvasElement) => c.toDataURL());
    const box = (await drawing.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await look();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    expect(await look()).not.toBe(before);
    await pass(page, 3000);
    await expect(caption).toContainText("Your Vault");
    await go(page, "Play again");
    await pass(page, 4000);
    await expect(caption).toContainText("Goa trip");
    await go(page, "Fit all");
    await expect(caption).toContainText("Drag to turn");
    await go(page, "Play again");
    await drawing.press("ArrowRight");
    await pass(page, 3000);
    await expect(caption).toContainText("Your Vault");
  });
});

test("the slider for the AI level follows the mouse, and shows what each level does to a memo", async ({ page }) => {
  await firstRun(page);
  await toMemos(page);
  const slider = page.getByRole("slider");
  const memo = page.getByTestId("memo-at-level");
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 30, y, { steps: 6 });
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuetext", "Fast");
  await expect(memo.locator("ins, del")).toHaveCount(0);
  await page.getByText("Accurate", { exact: true }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await expect(memo.locator("del")).toHaveCount(6);
});

test("everything fits the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await firstRun(page);
  const fits = async () => {
    await pass(page, 600);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: /^(Continue|Open Tesseract)$/ })).toBeInViewport({ ratio: 1 });
  };
  await fits();
  await go(page, "Continue");
  await fits();
  await page.getByRole("tab", { name: "Graph" }).click();
  await fits();
  await go(page, "Skip tour");
  await pick(page, "Board");
  for (const next of ["How do you talk?", "Let’s set up shop", "You’re all set"]) {
    await fits();
    await go(page, "Continue");
    await heading(page, next);
  }
  await fits();
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("nothing plays and the app simply opens; what went wrong is still said when it is slow to", async ({ page }) => {
    await firstRun(page);
    await go(page, "Continue");
    await expect(page.getByTestId("capture-board").locator(".board-card")).toHaveCount(4, { timeout: 1000 }); // no time to play in
    await go(page, "Back");
    await toDone(page);
    await fail(page, "update_settings");
    const slow = await hold(page, "vault_status");
    await go(page, "Open Tesseract");
    await slow.reached();
    await slow.release();
    await expect(page.locator("nav").first()).toBeVisible();
    expect(await entering(page).count()).toBe(0); // read once: played, it would be gone in ten seconds too
    await expect(page.getByText("Couldn't save your setup choices")).toBeVisible();
  });
});

test("the tour runs again from Settings", async ({ page }) => {
  await open(page);
  await settings(page, "About");
  await go(page, "Start the tour");
  const dialog = page.getByRole("dialog", { name: "See how it works" });
  await expect(dialog.getByRole("tab")).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
