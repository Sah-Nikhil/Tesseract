import type { Page } from "@playwright/test";
import { expect, open, rail, railButton, test, unhandledCommands } from "./fixtures";

/** v0.43: first run, the way into the app, and the tour in Settings. */

type Mock = { getCommand: (c: string) => ((a: Record<string, unknown>) => unknown) | undefined; setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void };
type Seen = { __calls: [string, Record<string, unknown>][] };

/** An app without a Vault until `choose_vault`. Records what setup does; `existing` is what the chosen folder holds. */
async function firstRun(page: Page, o: { existing?: unknown; fail?: string; free?: number } = {}) {
  await page.addInitScript((o) => {
    const install = window.setInterval(() => {
      const w = window as unknown as Seen & { __tesseract_mock?: Mock };
      const mock = w.__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      w.__calls = [];
      let made = false;
      let view: unknown = "inbox";
      const settings = mock.getCommand("get_settings")!;
      // As the app does: there are no settings to read before there is a Vault.
      mock.setCommand("get_settings", (a) => {
        if (!made) throw new Error("vault not initialized");
        return { ...(settings(a) as object), mainView: view };
      });
      mock.setCommand("vault_status", () => made);
      mock.setCommand("inspect_vault", () => o.existing ?? null);
      mock.setCommand("choose_vault", (a) => {
        w.__calls.push(["choose_vault", a]);
        if (o.fail) throw new Error(o.fail);
        made = true;
        view = a.mainView;
        return null;
      });
      mock.setCommand("update_settings", (a) => void w.__calls.push(["update_settings", a.patch as Record<string, unknown>]));
      if (o.free !== undefined) mock.setCommand("ai_setup_estimate", () => ({ pending: true, remainingBytes: 6.4e9, neededBytes: 6.8e9, freeBytes: o.free }));
      mock.setCommand("start_ai_setup", () => {
        w.__calls.push(["start_ai_setup", {}]);
        return null;
      });
    }, 0);
  }, o);
  await page.goto("/");
  await page.getByRole("heading", { name: "Welcome to Tesseract" }).waitFor();
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as Seen).__calls);
const go = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const heading = (page: Page, name: string) => expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
const shot = (page: Page, name: string) => page.screenshot({ path: `../../screenshots/desktop/onboarding-${name}.png` });
const pick = (page: Page, view: "Board" | "Map") => page.getByRole("radio", { name: view }).check({ force: true });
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

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_43 each step renders (${theme})`, async ({ page }) => {
      await firstRun(page);
      await page.waitForTimeout(3900);
      await shot(page, `1-welcome-${theme}`);
      await go(page, "Continue");
      await expect(page.getByRole("button", { name: "Play again" })).toBeVisible({ timeout: 8000 });
      await shot(page, `2-capture-${theme}`);
      await page.getByRole("tab", { name: "Voice memos" }).click();
      await expect(page.getByRole("button", { name: "Play again" })).toBeVisible({ timeout: 9000 });
      await shot(page, `3-voice-${theme}`);
      await page.getByRole("tab", { name: "Search" }).click();
      await expect(page.getByRole("button", { name: "Play again" })).toBeVisible({ timeout: 6000 });
      await shot(page, `4-search-${theme}`);
      await page.getByRole("tab", { name: "Graph" }).click();
      await expect(page.getByRole("status")).toContainText("4 linked Objects", { timeout: 6000 });
      await page.waitForTimeout(1500);
      await shot(page, `5-graph-${theme}`);
      await go(page, "Continue");
      await page.waitForTimeout(900);
      await pick(page, "Map");
      await page.waitForTimeout(300);
      await shot(page, `5-view-${theme}`);
      await go(page, "Continue");
      await page.waitForTimeout(600);
      await shot(page, `5-memos-${theme}`);
      await go(page, "Continue");
      await page.waitForTimeout(600);
      await shot(page, `6-shop-${theme}`);
      await go(page, "Continue");
      await page.waitForTimeout(600);
      await shot(page, `7-done-${theme}`);
      expect(await unhandledCommands(page)).toEqual([]);
    });

    test(`v0_43 the way in shows no part of the app until it ends (${theme})`, async ({ page }) => {
      await firstRun(page);
      await toDone(page);
      await go(page, "Open Tesseract");
      const cover = page.locator("[data-entering]");
      await expect(cover).toHaveAttribute("data-entering", "logo");
      // The app is there, behind something opaque, and takes no keys.
      await page.locator("nav").first().waitFor({ state: "attached" });
      expect(await cover.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/, 0\)$|\/ 0\)$|transparent/);
      expect(await page.evaluate(() => document.getElementById("root")?.inert)).toBe(true);
      await page.waitForTimeout(2800);
      await shot(page, `8-folding-${theme}`);
      await page.waitForTimeout(3300);
      await shot(page, `9-flying-${theme}`);
      await expect(cover).toHaveCount(0, { timeout: 6000 });
      expect(await page.evaluate(() => document.getElementById("root")?.inert)).toBe(false);
      await expect(page.locator("nav").first()).toBeVisible();
      await shot(page, `10-in-${theme}`);
    });
  });
}

test("v0_43 a new Vault gets every answer, the models inside it, and the download", async ({ page }) => {
  await firstRun(page);
  await toMemos(page);
  await page.getByRole("checkbox", { name: "English" }).click(); // the last one stays
  await expect(page.getByRole("checkbox", { name: "English" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Hindi" }).click();
  const slider = page.getByRole("slider", { name: "AI on your voice memos" });
  await expect(slider).toHaveAttribute("aria-valuetext", "Balanced");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await go(page, "Continue");
  await expect(page.getByText("C:\\Users\\you\\TesseractVault\\ai")).toBeVisible();
  await expect(page.getByText("1.4 GB, in the background")).toBeVisible(); // with the Hindi model
  await go(page, "Continue");
  await go(page, "Back");
  await go(page, "Back");
  await expect(page.getByRole("checkbox", { name: "Hindi" })).toBeChecked();
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await go(page, "Back");
  await expect(page.getByRole("radio", { name: "Board" })).toBeChecked();
  await go(page, "Continue");
  await go(page, "Continue");
  await go(page, "Continue");
  await go(page, "Open Tesseract");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  await page.mouse.click(300, 300); // skips the rest
  await expect(page.locator("[data-entering]")).toHaveCount(0);
  expect(await calls(page)).toEqual([
    ["choose_vault", { path: "C:\\Users\\you\\TesseractVault", aiDir: "C:\\Users\\you\\TesseractVault\\ai", mainView: "inbox" }],
    ["update_settings", { speechLanguages: ["en", "hi"], memoCleanup: "accurate", closeToTray: false, startMinimized: false, closeToTrayPromptShown: true }],
    ["start_ai_setup", {}],
  ]);
});

test("v0_43 an existing Vault keeps what nobody changed", async ({ page }) => {
  await firstRun(page, { existing: { aiDir: "E:\\models", speechLanguages: ["hi"], memoCleanup: "accurate", keepRunning: true } });
  await toShop(page);
  await expect(page.getByRole("radio", { name: "Another folder…" })).toBeChecked();
  await expect(page.getByText("E:\\models")).toBeVisible();
  await go(page, "Continue");
  await expect(page.getByRole("switch", { name: "Keep Tesseract always running" })).toBeChecked();
  await go(page, "Open Tesseract");
  await expect.poll(() => calls(page)).toContainEqual(["choose_vault", { path: "C:\\Users\\you\\TesseractVault", aiDir: null, mainView: "inbox" }]);
  await expect.poll(() => calls(page)).toContainEqual(["update_settings", { closeToTrayPromptShown: true }]);
});

/** Replaces a command from here on. `body` is the handler's source, since the page can't see this file. */
const command = (page: Page, name: string, body: string) =>
  page.evaluate(`void window.__tesseract_mock.setCommand(${JSON.stringify(name)}, (a) => { ${body} })`);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("v0_43 a slow folder holds setup, and the last one picked wins", async ({ page }) => {
  await firstRun(page);
  await toShop(page);
  await command(page, "inspect_vault", "return new Promise((r) => ((window.__answer ??= {})[a.path] = r))");
  for (const dir of ["X:\\slow", "Y:\\fast"]) {
    await command(page, "plugin:dialog|open", `return ${JSON.stringify(dir)}`);
    await go(page, "Change…");
    await expect(page.getByText(dir, { exact: true })).toBeVisible();
    await expect(button(page, "Continue")).toBeDisabled();
  }
  const reply = (dir: string) =>
    page.evaluate((dir) => (window as unknown as { __answer: Record<string, (v: null) => void> }).__answer[dir](null), dir);
  await reply("Y:\\fast");
  await expect(button(page, "Continue")).toBeEnabled();
  await reply("X:\\slow");
  await expect(page.getByText("Y:\\fast\\ai")).toBeVisible();
  await expect(page.getByText(/X:/)).toHaveCount(0);
});

test("v0_43 a folder that can't be read says so, and can be tried again", async ({ page }) => {
  await firstRun(page);
  await toShop(page);
  await command(page, "inspect_vault", "throw new Error('The network path was not found.')");
  await command(page, "plugin:dialog|open", "return 'N:\\\\gone'");
  await go(page, "Change…");
  await expect(page.getByRole("alert")).toContainText("The network path was not found.");
  await expect(page.getByText("C:\\Users\\you\\TesseractVault", { exact: true })).toBeVisible(); // still the one before
  await command(page, "inspect_vault", "return null");
  await go(page, "Try again");
  await expect(page.getByText("N:\\gone", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("v0_43 without the usual folder there is still a way on", async ({ page }) => {
  await page.addInitScript(() => {
    const t = window.setInterval(() => {
      const mock = (window as unknown as { __tesseract_mock?: Mock }).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(t);
      mock.setCommand("plugin:path|resolve_directory", (a) => {
        if (a.directory === 21) throw new Error("unknown path");
        return "C:\\AppData";
      });
    }, 0);
  });
  await firstRun(page);
  await toShop(page);
  await expect(page.getByRole("alert")).toContainText("unknown path");
  await expect(button(page, "Continue")).toBeDisabled();
  await command(page, "plugin:dialog|open", "return 'D:\\\\Mine'");
  await go(page, "Change…");
  await expect(page.getByText("D:\\Mine", { exact: true })).toBeVisible();
  await expect(button(page, "Continue")).toBeEnabled();
});

test("v0_43 an estimate for another folder doesn't stop the download", async ({ page }) => {
  await firstRun(page, { free: 2e9 });
  await toShop(page);
  await expect(page.getByRole("switch", { name: "Download the AI models now" })).toBeDisabled();
  await command(page, "ai_setup_estimate", "return new Promise(() => {})");
  await page.getByRole("radio", { name: "App data folder" }).click();
  await expect(page.getByRole("switch", { name: "Download the AI models now" })).toBeChecked();
  await go(page, "Continue");
  await go(page, "Open Tesseract");
  await expect.poll(async () => (await calls(page)).map(([c]) => c)).toContain("start_ai_setup");
});

test("v0_43 going back shows what the Vault has, not the defaults", async ({ page }) => {
  await firstRun(page, { existing: { aiDir: null, speechLanguages: ["hi"], memoCleanup: "accurate", keepRunning: false } });
  await toShop(page);
  await go(page, "Back");
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuetext", "Accurate");
  await expect(page.getByRole("checkbox", { name: "Hindi" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "English" })).not.toBeChecked();
});

test("v0_43 a skip while first run is still fading holds", async ({ page }) => {
  await firstRun(page);
  await toDone(page);
  await page.evaluate(() => {
    const seen: (string | null)[] = [];
    (window as unknown as { __phases: typeof seen }).__phases = seen;
    new MutationObserver(() => {
      const at = document.querySelector("[data-entering]")?.getAttribute("data-entering") ?? null;
      if (seen.at(-1) !== at) seen.push(at);
      if (at === "fade") window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-entering"] });
  });
  await go(page, "Open Tesseract");
  await expect(page.locator("nav").first()).toBeVisible();
  await page.waitForTimeout(1200);
  const phases = await page.evaluate(() => (window as unknown as { __phases: (string | null)[] }).__phases);
  expect(phases.filter(Boolean)).toEqual(["fade", "reveal"]);
  await expect(page.locator("[data-entering]")).toHaveCount(0);
});

test("v0_43 the open demo can be reached with Tab before it has a button", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  await page.getByRole("tab", { name: "Capture" }).press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tabpanel")).toBeFocused();
});

test("v0_43_1 Map opens on the Graph, and nothing is picked for you", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  await go(page, "Skip tour");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(button(page, "Continue")).toBeDisabled();
  await pick(page, "Board");
  await page.keyboard.press("ArrowRight"); // by keyboard too
  await expect(page.getByRole("radio", { name: "Map" })).toBeChecked();
  await go(page, "Continue");
  await go(page, "Continue");
  await go(page, "Continue");
  // Every screen that appears, however briefly.
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { __screens: Set<string> }).__screens = seen;
    new MutationObserver(() => {
      if (document.querySelector(".board-toolbar")) seen.add("inbox");
      if (document.querySelector("[data-testid=graph-screen]")) seen.add("graph");
    }).observe(document.body, { childList: true, subtree: true });
  });
  await go(page, "Open Tesseract");
  await expect(page.getByTestId("graph-screen")).toBeAttached();
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  await page.mouse.click(300, 300);
  await expect(page.locator("[data-entering]")).toHaveCount(0);
  await expect(page.getByTestId("graph-screen")).toBeVisible();
  expect(await page.evaluate(() => [...(window as unknown as { __screens: Set<string> }).__screens])).toEqual(["graph"]);
  expect((await calls(page))[0][1]).toMatchObject({ mainView: "graph" });
});

test("v0_43_1 the Graph demo turns, picks and lets go", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  await page.getByRole("tab", { name: "Graph" }).click();
  const caption = page.getByRole("status");
  await expect(caption).toContainText("Drag to turn");
  const box = (await page.getByTestId("tour-graph").boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const look = () => page.getByTestId("tour-graph").locator("canvas").first().evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await page.mouse.move(x, y);
  const before = await look();
  await page.mouse.down();
  await page.mouse.move(x + 160, y + 40, { steps: 6 });
  await page.mouse.up();
  expect(await look()).not.toBe(before);
  await page.waitForTimeout(3000);
  await expect(caption).toContainText("Your Vault"); // the script let go
  await go(page, "Play again");
  await expect(caption).toContainText("Goa trip", { timeout: 6000 });
  await go(page, "Fit all");
  await expect(caption).toContainText("Drag to turn");
  // The arrow keys take over as well.
  await go(page, "Play again");
  await page.getByTestId("tour-graph").locator("canvas").first().press("ArrowRight");
  await page.waitForTimeout(3000);
  await expect(caption).toContainText("Your Vault");
});

test("v0_43 a Vault that can't be made says why and keeps the answers", async ({ page }) => {
  await firstRun(page, { fail: "Access is denied. (os error 5)" });
  await toDone(page);
  await go(page, "Open Tesseract");
  await expect(page.getByRole("alert")).toContainText("Access is denied");
  await expect(page.locator("[data-entering]")).toHaveCount(0);
  expect((await calls(page)).map(([c]) => c)).toEqual(["choose_vault"]);
  await expect(page.getByRole("button", { name: "Open Tesseract" })).toBeEnabled();
});

test("v0_43 too little space is said before the Vault is made, and nothing is downloaded", async ({ page }) => {
  await firstRun(page, { free: 2e9 });
  await toShop(page);
  await expect(page.getByText("Needs 6.6 GB free there; 2.0 GB available.")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Download the AI models now" })).toBeDisabled();
  await go(page, "Continue");
  await go(page, "Open Tesseract");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  expect((await calls(page)).map(([c]) => c)).toEqual(["choose_vault", "update_settings"]);
});

test("v0_43 the slider follows the mouse", async ({ page }) => {
  await firstRun(page);
  await toMemos(page);
  const slider = page.getByRole("slider");
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 30, y, { steps: 6 });
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuetext", "Fast");
  await expect(page.getByTestId("memo-at-level").locator("ins, del")).toHaveCount(0);
  await page.getByText("Accurate", { exact: true }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Accurate");
  await expect(page.getByTestId("memo-at-level").locator("del")).toHaveCount(6);
});

test("v0_43 the demos can be tried", async ({ page }) => {
  await firstRun(page);
  await go(page, "Continue");
  const cards = page.getByTestId("capture-board").locator(".board-card");
  await expect(cards).toHaveCount(4, { timeout: 6000 });
  const first = (await cards.first().boundingBox())!;
  await page.mouse.move(first.x + 40, first.y + 15);
  await page.mouse.down();
  await page.mouse.move(first.x + 90, first.y + 75, { steps: 5 });
  await page.mouse.up();
  const moved = (await cards.first().boundingBox())!;
  expect(Math.round(moved.y - first.y)).toBe(60);
  await page.getByRole("button", { name: /^Note/ }).click();
  await page.getByRole("textbox", { name: "New note" }).pressSequentially("My own note");
  await page.keyboard.press("Enter");
  await expect(cards).toHaveCount(5);
  await expect(cards.last()).toContainText("My own note");
  await go(page, "Play again");
  await expect(cards).toHaveCount(3);

  await page.getByRole("tab", { name: "Search" }).click();
  const field = page.getByPlaceholder("Search your Vault…");
  await field.click();
  await field.fill("rice");
  await page.waitForTimeout(1500);
  await expect(field).toHaveValue("rice"); // the script let go
  await field.press("Enter");
  await expect(page.locator("article mark")).toHaveText("rice");
});

test("v0_43 everything fits the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await firstRun(page);
  const fits = async (name: string) => {
    await page.waitForTimeout(600);
    await shot(page, `small-${name}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: /^(Continue|Open Tesseract)$/ })).toBeInViewport({ ratio: 1 });
  };
  await fits("welcome");
  await go(page, "Continue");
  await fits("tour");
  await page.getByRole("tab", { name: "Graph" }).click();
  await fits("tour-graph");
  await go(page, "Skip tour");
  await pick(page, "Board");
  await fits("view");
  await go(page, "Continue");
  await fits("memos");
  await go(page, "Continue");
  await fits("shop");
  await go(page, "Continue");
  await fits("done");
});

test("v0_43 the keyboard is enough, and skips the way in", async ({ page }) => {
  await firstRun(page);
  await toDone(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.getByRole("button", { name: "Open Tesseract" }).press("Enter");
  await expect(page.locator("[data-entering=logo]")).toBeVisible();
  await page.keyboard.press("Control+k"); // skips, and does not reach the app
  await expect(page.locator("[data-entering]")).toHaveCount(0);
  await expect(page.getByPlaceholder("Search your Vault…")).toHaveCount(0);
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("v0_43 nothing plays, and the app simply opens", async ({ page }) => {
    await firstRun(page);
    await go(page, "Continue");
    await expect(page.getByTestId("capture-board").locator(".board-card")).toHaveCount(4, { timeout: 1000 });
    await go(page, "Skip tour");
    await pick(page, "Map");
    await go(page, "Continue");
    await go(page, "Continue");
    await go(page, "Continue");
    await go(page, "Open Tesseract");
    await expect(page.locator("nav").first()).toBeVisible();
    await expect(page.locator("[data-entering]")).toHaveCount(0);
  });

  test("v0_43 what went wrong is still said when the app is slow to open", async ({ page }) => {
    await firstRun(page);
    await toDone(page);
    await command(page, "update_settings", "throw new Error('disk full')");
    await command(page, "vault_status", "return new Promise((r) => setTimeout(() => r(true), 1000))");
    await go(page, "Open Tesseract");
    await expect(page.getByText("Couldn't save your setup choices", { exact: false })).toBeVisible();
  });
});

test.describe("with a Vault whose main view is the Graph", () => {
  test.use({ mainView: "graph" });
  test("v0_43 the way in ends on the Graph, not the Inbox", async ({ page }) => {
    await firstRun(page, { existing: { aiDir: null, speechLanguages: ["en"], memoCleanup: "balanced", keepRunning: false } });
    await toDone(page, "Map");
    await go(page, "Open Tesseract");
    await expect(page.locator("[data-entering=logo]")).toBeVisible();
    await page.keyboard.press("Control+n"); // skips, and does not open the create bar
    await expect(page.locator("[data-entering]")).toHaveCount(0);
    await expect(railButton(page, "Graph")).toBeVisible();
    await expect(railButton(page, "Inbox")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await unhandledCommands(page)).toEqual([]);
  });
});

test("v0_43 the tour runs again from Settings", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.locator("nav").nth(1).getByRole("button", { name: "About" }).click();
  await go(page, "Start the tour");
  const dialog = page.getByRole("dialog", { name: "See how it works" });
  await expect(dialog.getByRole("tab")).toHaveCount(4);
  await page.waitForTimeout(4200);
  await shot(page, "replay");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
