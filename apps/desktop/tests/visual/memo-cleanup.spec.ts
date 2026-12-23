import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * v0.40: a Hindi memo is cleaned up in three levels, chosen at setup and in Settings, and its words
 * as heard are one click away. What the levels do is `cargo test v0_40`.
 */

test("v0_40 Clean up Hindi memos is a Voice memos setting, Balanced by default", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const trigger = page.getByRole("combobox", { name: "Clean up Hindi memos" });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toHaveText("Balanced");
  await page.screenshot({ path: "../../screenshots/desktop/settings-memo-cleanup.png" });
  await trigger.click();
  await page.getByRole("option", { name: "Accurate" }).click();
  await expect(trigger).toHaveText("Accurate");
  await expect(page.getByText("applies corrections you make while speaking", { exact: false })).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_40 setup asks how tidy Hindi memos should be and saves the answer", async ({ page }) => {
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const w = window as unknown as {
        __saved: unknown[];
        __tesseract_mock?: { setCommand: (c: string, h: (a: { patch?: unknown }) => unknown) => void };
      };
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      w.__saved = [];
      w.__tesseract_mock.setCommand("vault_status", () => false);
      w.__tesseract_mock.setCommand("choose_vault", () => null);
      w.__tesseract_mock.setCommand("update_settings", (a) => {
        w.__saved.push(a.patch);
        return null;
      });
    }, 0);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Use default" }).click();
  await expect(page.getByText("How tidy should Hindi memos be?")).toBeVisible();
  await expect(page.getByRole("radio", { name: /^Balanced/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: /^Accurate/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "../../screenshots/desktop/first-run-memos.png" });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("radio", { name: /^Accurate/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Default \(app data folder\)/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __saved: unknown[] }).__saved)).toContainEqual({ memoCleanup: "accurate" });
});

test("v0_40 a cleaned memo shows its words as heard on request", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type Obj = Record<string, unknown> & { id: string };
    const mock = (window as unknown as {
      __tesseract_mock: {
        getCommand: (c: string) => ((a: Record<string, unknown>) => unknown) | undefined;
        setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void;
      };
    }).__tesseract_mock;
    const get = mock.getCommand("get_object")!;
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return {
        ...o,
        transcriptBy: "desktop",
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Kal subah 11 baje milte hain." }] }] }),
        transcriptOriginal: {
          text: "umm कल सुबह दस बजे नहीं ग्यारह बजे मिलते हैं",
          segments: null,
          clean: { words: ["", "कल", "सुबह", "", "", "", "ग्यारह", "बजे", "मिलते", "हैं।"] },
        },
      };
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Kal subah 11 baje milte hain.").waitFor();
  await page.getByRole("button", { name: "As heard" }).click();
  await expect(page.getByTestId("memo-heard")).toHaveText("Umm kal subah 10 baje nahi 11 baje milte hain");
  await page.screenshot({ path: "../../screenshots/desktop/memo-as-heard.png" });
  await page.getByRole("button", { name: "Cleaned up" }).click();
  await expect(page.getByText("Kal subah 11 baje milte hain.")).toBeVisible();
  await expect(page.getByTestId("memo-heard")).toHaveCount(0);
});
