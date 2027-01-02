import { beforeBoot, emit, expect, fail, open, rail, settings, test, withMock, type Page } from "./fixtures";

/** Settings: the choices that save, the speech models that follow the languages, backup drives and licences. */

/** A row that saves on a button: the field lines up with every other control, and Apply shows beside it. */
test("a field with nothing to apply sits flush right, and doesn't move when Apply shows", async ({ page }) => {
  await open(page);
  await settings(page, "Phone sync");
  const field = page.locator("#settings-max-devices");
  const controls = field.locator("xpath=..");
  const [before, row] = [(await field.boundingBox())!, (await controls.boundingBox())!];
  expect(Math.abs(before.x + before.width - (row.x + row.width))).toBeLessThan(1);
  await field.fill("5");
  const apply = controls.getByRole("button", { name: "Apply" });
  await expect(apply).toBeVisible();
  expect((await apply.boundingBox())!.x).toBeLessThan(before.x);
  expect((await field.boundingBox())!.x).toBe(before.x);
});

test("every list in General and AI models offers its values, starts on the default and keeps the one picked", async ({ page }) => {
  await open(page);
  /** The row's name, its values, the default, the one to pick, and what the row then says. */
  const pick = async (name: string, options: string[], first: string, next: string, hint?: string) => {
    const list = page.getByRole("combobox", { name });
    await expect(list).toHaveText(first);
    await list.click();
    await expect(page.getByRole("option")).toHaveText(options);
    await page.getByRole("option", { name: next, exact: true }).click();
    await expect(list).toHaveText(next);
    if (hint) await expect(page.getByText(hint)).toBeVisible();
  };
  await settings(page, "General");
  await pick("Version history", ["1 week", "30 days", "90 days", "1 year", "Forever"], "30 days", "Forever");
  await settings(page, "AI models");
  await pick("Phone memos are transcribed by", ["Phone", "Desktop"], "Phone", "Desktop", "This desktop transcribes once the phone reaches it.");
  await pick("Keep incomplete transcripts after", ["1 hour", "6 hours", "24 hours", "3 days", "Never"], "24 hours", "3 days");
  await pick("Hindi transcripts in", ["Latin", "देवनागरी"], "Latin", "देवनागरी", "Hindi in Devanagari: “क्या कर रहे हो”.");
  await pick("AI level", ["Fast", "Balanced", "Accurate"], "Balanced", "Accurate", "adds missing full stops with AI. Your phone has its own AI level.");
});

// --- The speech models follow the languages ------------------------------------------------------

const speech = (page: Page, languages: string[], hindi: { installed: boolean } | null) =>
  withMock(
    page,
    (mock, [languages, hindi]) =>
      mock.setCommand("speech_models_status", () => ({
        languages,
        models: hindi
          ? [
              {
                language: "hi",
                name: "SraVaani 1.5",
                needed: languages.includes("hi"),
                slot: "hindi-speech",
                model: { id: "sravaani-1.5-q8_0", label: "SraVaani 1.5 (Hindi transcription)", sizeMb: 540, installed: hindi.installed },
              },
            ]
          : [],
      })),
    [languages, hindi] as const,
  );

test("Hindi among the languages brings its model, downloads only when asked, and stays until it is deleted", async ({ page }) => {
  await open(page);
  await settings(page, "AI models");
  const hindi = page.getByRole("group", { name: "Languages you speak" }).getByRole("checkbox", { name: "Hindi" });
  const row = page.locator("div.px-4").filter({ hasText: /^SraVaani 1\.5 \(Hindi transcription\)/ });
  const setUp = (size: string) => expect(page.getByRole("button", { name: `Set up AI (${size})` })).toBeVisible();
  await expect(page.getByText("Every language: Whisper.")).toBeVisible();
  await expect(row).toHaveCount(0);
  await setUp("583 MB");

  await hindi.click();
  await expect(hindi).toBeChecked();
  await expect(page.getByText("Hindi: SraVaani 1.5, once downloaded. Other languages: Whisper.")).toBeVisible();
  await expect(row.getByRole("button", { name: "Download" })).toBeVisible();
  await setUp("1.1 GB");

  const progress = { slot: "hindi-speech", modelId: "sravaani-1.5-q8_0", file: "sravaani-1.5-Q8_0.gguf", total: 540187040, error: null };
  await emit(page, "model-download-progress", { ...progress, downloaded: 205000000, done: false });
  await expect(row.getByText("38%")).toBeVisible();
  await expect(row.getByRole("button", { name: /^Stop downloading/ })).toBeVisible();
  await speech(page, ["en", "hi"], { installed: true });
  await emit(page, "model-download-progress", { ...progress, downloaded: 540187040, done: true });
  await expect(row.getByText("Installed")).toBeVisible();
  await expect(page.getByText("Hindi: SraVaani 1.5. Other languages: Whisper.")).toBeVisible();

  await speech(page, ["en"], { installed: true });
  await hindi.click();
  await expect(hindi).not.toBeChecked();
  await setUp("583 MB");
  await expect(row.getByText("Installed")).toBeVisible();
  await speech(page, ["en"], { installed: false });
  await row.getByRole("button", { name: /^Delete/ }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);

  // A computer whose processor can't run that engine.
  await speech(page, ["en", "hi"], null);
  await rail(page, "Inbox");
  await settings(page, "AI models");
  await expect(hindi).toBeChecked();
  await expect(page.getByText("Every language: Whisper.")).toBeVisible();
  await expect(page.getByText("SraVaani")).toHaveCount(0);
});

/** A run keeps going on other screens, so its bar reads the jobs and not the dialog that started it. */
test("timings for older memos are started from a dialog that says how long, shown in Insights, and cancelled there", async ({ page }) => {
  await open(page);
  await settings(page, "AI models");
  await page.getByRole("button", { name: "Find timings…" }).click();
  await expect(page.getByTestId("timings-estimate")).toHaveText("2 memos · 5 min of audio · under a minute");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Finding timings for 2 memos in the background.")).toBeVisible();
  await expect(page.getByText("Finding timings · 0%")).toBeVisible();

  await rail(page, "Insights");
  await page.getByTitle("Background work").click();
  await page.getByTestId("memo-timings-progress").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Stopped. 0 memos got timings; 2 not reached.")).toBeVisible();
});

// --- Backup ------------------------------------------------------------------------------------------

const drive = (letter: string, name: string, holdsVault: boolean) => ({
  mountPoint: `${letter}:\\`,
  name,
  totalSpace: 1_000_163_246_080,
  availableSpace: 416_007_847_936,
  holdsVault,
});

test("Backup never offers the drive the Vault is on, and shows snapshot names as dates", async ({ page }) => {
  await beforeBoot(page, (mock, drives) => mock.setCommand("list_removable_drives", () => drives), [
    drive("E", "Extreme SSD", true),
    drive("F", "BACKUP", false),
  ]);
  await open(page);
  await settings(page, "Backup");
  const picker = page.getByRole("combobox", { name: "Backup drive" });
  await expect(picker).toHaveText("BACKUP (F:\\)");
  await picker.click();
  await expect(page.getByRole("option")).toHaveText(["BACKUP (F:\\)"]);
  await page.keyboard.press("Escape");
  // `2026-09-14T22-05-00` and `2026-09-11-2205`, the two shapes Rust has written.
  await expect(page.getByRole("cell", { name: /^Sep 14, 2026, 10:05\sPM$/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /^Sep 11, 2026, 10:05\sPM$/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /2026-09-1\d/ })).toHaveCount(0);

  for (const [drives, says] of [
    [[drive("E", "Extreme SSD", true)], "Only the drive holding your Vault is connected."],
    [[], "No external drive connected."],
  ] as const) {
    await withMock(page, (mock, drives) => mock.setCommand("list_removable_drives", () => drives), drives);
    await rail(page, "Inbox");
    await settings(page, "Backup");
    await expect(page.getByText(says)).toBeVisible();
    await expect(page.getByRole("button", { name: "Back up now" })).toHaveCount(0);
  }
});

// --- Licences -----------------------------------------------------------------------------------------

test("the licence list opens from About, searches and expands; a build without the file says why", async ({ page }) => {
  const why = "The licence list is not in this build.";
  await open(page);
  const file = await fail(page, "third_party_licences", why);
  const view = async () => {
    await settings(page, "About");
    await page.getByRole("button", { name: "View third-party licences" }).click();
  };
  const search = page.getByLabel("Search components and licences");
  await view();
  await expect(page.locator("p[role=alert]").filter({ hasText: why })).toBeVisible();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: why })).toBeVisible();
  await expect(search).toBeDisabled();

  await file.heal();
  await page.getByRole("main").getByRole("button", { name: "About" }).click();
  await view();
  await expect(page.getByRole("heading", { name: "Third-party licences" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("6 components");
  await search.fill("libopus");
  await expect(page.getByRole("status")).toHaveText("1 of 6");
  const libopus = page.getByRole("button", { name: /libopus/ });
  await libopus.click();
  await expect(libopus).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(/Redistributions in binary form must reproduce/)).toBeVisible();
  await page.getByRole("button", { name: "About", exact: true }).last().click();
  await expect(page.getByText("Third-party licences", { exact: true })).toBeVisible();
});
