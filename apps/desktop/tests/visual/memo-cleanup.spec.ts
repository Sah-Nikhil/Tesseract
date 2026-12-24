import { emit, expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.40: setup and Settings ask which languages the user speaks, from which the speech models follow,
 * and the level of AI, which is how much a memo is cleaned up. A memo's words as heard are one
 * click away. What the languages and the levels do is `cargo test v0_40`.
 */

test("v0_40 the level of AI is a Voice memos setting, Balanced by default", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const trigger = page.getByRole("combobox", { name: "AI level" });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toHaveText("Balanced");
  await page.screenshot({ path: "../../screenshots/desktop/settings-memo-cleanup.png" });
  await trigger.click();
  await page.getByRole("option", { name: "Accurate" }).click();
  await expect(trigger).toHaveText("Accurate");
  await expect(page.getByText("adds missing full stops with AI. Your phone has its own AI level.", { exact: false })).toBeVisible();
  await trigger.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "../../screenshots/desktop/settings-memo-cleanup-accurate.png" });
  expect(await unhandledCommands(page)).toEqual([]);
});

type Mock = {
  setCommand: (c: string, h: (a: { patch?: unknown }) => unknown) => void;
};

/** Fakes what Rust answers about the languages and the Hindi model (`speech_models_status`). */
const setSpeech = (page: Page, languages: string[], hindi: { installed: boolean } | null) =>
  page.evaluate(
    ([langs, st]) =>
      (window as unknown as { __tesseract_mock: Mock }).__tesseract_mock.setCommand("speech_models_status", () => ({
        languages: langs,
        models: st
          ? [
              {
                language: "hi",
                name: "SraVaani 1.5",
                needed: langs.includes("hi"),
                slot: "hindi-speech",
                model: { id: "sravaani-1.5-q8_0", label: "SraVaani 1.5 (Hindi transcription)", sizeMb: 540, installed: st.installed },
              },
            ]
          : [],
      })),
    [languages, hindi] as const,
  );

async function openModels(page: Page) {
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40 setup asks for the languages and the level of AI, and saves both (${theme})`, async ({ page }) => {
      await page.addInitScript(() => {
        const install = window.setInterval(() => {
          const w = window as unknown as { __saved: unknown[]; __tesseract_mock?: Mock };
          if (!w.__tesseract_mock) return;
          window.clearInterval(install);
          w.__saved = [];
          let open = false;
          w.__tesseract_mock.setCommand("vault_status", () => open);
          // The Vault exists from here on, so the app takes first run's place, as it really does.
          w.__tesseract_mock.setCommand("choose_vault", () => {
            open = true;
            return null;
          });
          w.__tesseract_mock.setCommand("update_settings", (a) => {
            w.__saved.push(a.patch);
            return null;
          });
        }, 0);
      });
      await page.goto("/");
      await page.getByRole("button", { name: "Use default" }).click();
      await expect(page.getByText("Which languages do you speak?")).toBeVisible();
      const language = (name: string) => page.getByRole("checkbox", { name });
      await expect(page.getByRole("checkbox")).toHaveCount(8);
      await expect(page.getByRole("checkbox", { checked: true })).toHaveText("English");
      await expect(page.getByRole("radio", { name: /^Balanced/ })).toHaveAttribute("aria-checked", "true");
      await expect(page.getByText("For memos transcribed on this computer. Your phone has its own AI level.")).toBeVisible();
      await language("English").click(); // the last one stays
      await expect(language("English")).toBeChecked();
      await language("Hindi").click();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `../../screenshots/desktop/first-run-languages-${theme}.png` });
      // Everything fits the window the app opens at.
      await expect(page.getByRole("button", { name: "Back" })).toBeInViewport({ ratio: 1 });

      await page.getByRole("radio", { name: /^Accurate/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Back" }).click();
      await expect(language("Hindi")).toBeChecked();
      await expect(page.getByRole("radio", { name: /^Accurate/ })).toHaveAttribute("aria-checked", "true");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: /Default \(app data folder\)/ }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __saved: unknown[] }).__saved))
        .toContainEqual(expect.objectContaining({ speechLanguages: ["en", "hi"], memoCleanup: "accurate" }));
    });

    test(`v0_40 Hindi among the languages brings its model, and only offers it (${theme})`, async ({ page }) => {
      await open(page);
      await openModels(page);
      const languages = page.getByRole("group", { name: "Languages you speak" });
      const hindi = languages.getByRole("checkbox", { name: "Hindi" });
      const row = page.locator("div.px-4").filter({ hasText: /^SraVaani 1\.5 \(Hindi transcription\)/ });
      const shot = async (name: string) => {
        await languages.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `../../screenshots/desktop/settings-languages-${name}-${theme}.png` });
      };
      await expect(page.getByText("Every language: Whisper.")).toBeVisible();
      await expect(row).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Set up AI (583 MB)" })).toBeVisible();
      await shot("english");

      await hindi.click();
      await expect(hindi).toBeChecked();
      await expect(page.getByText("Hindi: SraVaani 1.5, once downloaded. Other languages: Whisper.")).toBeVisible();
      await expect(row.getByRole("button", { name: "Download" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Set up AI (1.1 GB)" })).toBeVisible();
      await shot("hindi");

      const progress = { slot: "hindi-speech", modelId: "sravaani-1.5-q8_0", file: "sravaani-1.5-Q8_0.gguf", total: 540187040, error: null };
      await emit(page, "model-download-progress", { ...progress, downloaded: 205000000, done: false });
      await expect(row.getByText("38%")).toBeVisible();
      await expect(row.getByRole("button", { name: /^Stop downloading/ })).toBeVisible();
      await shot("downloading");

      await setSpeech(page, ["en", "hi"], { installed: true });
      await emit(page, "model-download-progress", { ...progress, downloaded: 540187040, done: true });
      await expect(row.getByText("Installed")).toBeVisible();
      await expect(page.getByText("Hindi: SraVaani 1.5. Other languages: Whisper.")).toBeVisible();
      await shot("installed");

      // Without Hindi the file stays, with its delete, until the user removes it.
      await setSpeech(page, ["en"], { installed: true });
      await hindi.click();
      await expect(hindi).not.toBeChecked();
      await expect(page.getByRole("button", { name: "Set up AI (583 MB)" })).toBeVisible();
      await expect(row.getByText("Installed")).toBeVisible();
      await setSpeech(page, ["en"], { installed: false });
      await row.getByRole("button", { name: /^Delete/ }).click();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(row).toHaveCount(0);
      await expect(page.getByText("Every language: Whisper.")).toBeVisible();
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_40 where the engine cannot run, Hindi is left to Whisper", async ({ page }) => {
  await open(page);
  await setSpeech(page, ["en", "hi"], null);
  await openModels(page);
  await expect(page.getByRole("checkbox", { name: "Hindi" })).toBeChecked();
  await expect(page.getByText("Every language: Whisper.")).toBeVisible();
  await expect(page.getByText("SraVaani")).toHaveCount(0);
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
