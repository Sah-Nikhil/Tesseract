import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * v0.37.1 (ADR-0060, 2026-12-10 amendment): Hindi transcripts are shown in Latin letters by
 * default, with Devanagari on request. Settings → AI models → Voice memos holds the Vault-level
 * "Hindi transcripts in" choice the phone mirrors; a memo whose Hindi transcript the user edited
 * says the setting no longer changes it.
 *
 * What the Rust core does with the setting (the original kept, re-derived on a change, frozen by
 * a hand edit, the phone's push and pull) is `cargo test v0_37_1`.
 */

test("v0_37_1 the Hindi script is a Voice memos setting, Latin by default", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const trigger = page.getByRole("combobox", { name: "Hindi transcripts in" });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toHaveText("Latin");
  await expect(page.getByText("Hindi as you would type it: “kya kar rahe ho”.", { exact: false })).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/settings-hindi-script.png" });
  await trigger.click();
  for (const label of ["Latin", "देवनागरी"]) {
    await expect(page.getByRole("option", { name: label })).toBeVisible();
  }
  await page.getByRole("option", { name: "देवनागरी" }).click();
  await expect(trigger).toHaveText("देवनागरी");
  await expect(page.getByText("Hindi in Devanagari: “क्या कर रहे हो”.", { exact: false })).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 an edited Hindi memo says the script setting no longer changes it", async ({ page }) => {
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
    const words = "mujhe kal sabzi leni hai, aur doodh bhi!";
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return {
        ...o,
        transcriptBy: "user",
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] }),
        transcriptOriginal: { text: "मुझे कल सब्ज़ी लेनी है और दूध भी", segments: null },
      };
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("mujhe kal sabzi leni hai", { exact: false }).waitFor();
  await expect(page.getByTestId("memo-script-frozen")).toHaveText(
    "You edited this transcript, so it stays as you wrote it. The Hindi script setting doesn’t change it.",
  );
  await page.screenshot({ path: "../../screenshots/desktop/memo-hindi-edited.png" });
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 a memo with no Hindi original shows no such note", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Okay so the point of point twelve").waitFor();
  await expect(page.getByTestId("memo-script-frozen")).toHaveCount(0);
});

test("v0_37_1 round 4: with Devanagari chosen, a Latin edit shows the original and comes back to the edit, nothing lost", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type Obj = Record<string, unknown> & { id: string };
    type Handler = (a: Record<string, unknown>) => unknown;
    const mock = (window as unknown as {
      __tesseract_mock: { getCommand: (c: string) => Handler | undefined; setCommand: (c: string, h: Handler) => void };
    }).__tesseract_mock;
    const settings = mock.getCommand("get_settings")!;
    mock.setCommand("get_settings", (a) => ({ ...(settings(a) as object), hindiScript: "devanagari" }));
    const original = { text: "मुझे कल सब्ज़ी लेनी है", segments: null };
    const edit = "mujhe kal sabzi leni hai!";
    let view: string | null = null;
    const calls: unknown[] = [];
    (window as unknown as { __viewCalls: unknown[] }).__viewCalls = calls;
    const doc = (t: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });
    const get = mock.getCommand("get_object")!;
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      // What the Rust shows: the original while the view is the original (Devanagari chosen).
      return {
        ...o,
        transcriptBy: "user",
        transcriptSegments: null,
        content: doc(view === "original" ? original.text : edit),
        transcriptOriginal: original,
        transcriptUserEdit: edit,
        transcriptView: view,
      };
    });
    mock.setCommand("set_transcript_view", (a) => {
      calls.push(a.view);
      view = a.view === "original" ? "original" : null;
      return null;
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  const offer = page.getByTestId("memo-offer-original");
  await expect(offer).toContainText("You edited this in Latin. Show the original Devanagari instead?");
  await page.screenshot({ path: "../../screenshots/desktop/memo-offer-original.png" });
  await offer.getByRole("button", { name: "Show the original Devanagari" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByText("मुझे कल सब्ज़ी लेनी है").waitFor();
  await expect(offer).toContainText("Showing the original Devanagari. Your Latin edit is kept.");
  await page.screenshot({ path: "../../screenshots/desktop/memo-showing-original.png" });
  await offer.getByRole("button", { name: "Back to my edit" }).click();
  await page.getByText("mujhe kal sabzi leni hai!").waitFor();
  expect(await page.evaluate(() => (window as unknown as { __viewCalls: unknown[] }).__viewCalls)).toEqual(["original", "edit"]);
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 round 3: with Latin chosen, the same memo shows the frozen note, not the offer", async ({ page }) => {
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
        transcriptBy: "user",
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "mujhe kal sabzi leni hai!" }] }] }),
        transcriptOriginal: { text: "मुझे कल सब्ज़ी लेनी है", segments: null },
      };
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await expect(page.getByTestId("memo-script-frozen")).toBeVisible();
  await expect(page.getByTestId("memo-offer-original")).toHaveCount(0);
});

test("v0_37_1 round 6: a spelling fix is asked about after the save, a misheard word is not; Settings lists and deletes it", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type Obj = Record<string, unknown> & { id: string };
    type Handler = (a: Record<string, unknown>) => unknown;
    const mock = (window as unknown as {
      __tesseract_mock: { getCommand: (c: string) => Handler | undefined; setCommand: (c: string, h: Handler) => void };
    }).__tesseract_mock;
    const get = mock.getCommand("get_object")!;
    // A memo still showing its derived Latin (nobody edited it).
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return {
        ...o,
        transcriptBy: null,
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Bahut accha hai wo kal aaya" }] }] }),
        transcriptOriginal: { text: "बहुत अच्छा है वो कल आया", segments: null },
      };
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Bahut accha hai wo kal aaya").waitFor();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Transcript" }).fill("Bohot achha hai wo kal aayi");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const asks = page.getByTestId("memo-spelling-ask");
  // "aaya" → "aayi" is a different word (gender), so only the two spelling fixes are asked.
  await expect(asks).toHaveCount(2);
  await expect(asks.nth(0)).toContainText("Always write अच्छा as ‘achha’?");
  await expect(asks.nth(1)).toContainText("Always write बहुत as ‘bohot’?");
  await page.screenshot({ path: "../../screenshots/desktop/memo-spelling-ask.png" });
  await asks.nth(0).getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("Spelling kept for new memos")).toBeVisible();
  await asks.nth(0).getByRole("button", { name: "No" }).click();
  await expect(asks).toHaveCount(0);

  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const list = page.getByTestId("learned-spellings");
  await list.scrollIntoViewIfNeeded();
  await expect(list).toContainText("अच्छा → achha");
  await expect(list).not.toContainText("bohot");
  await page.screenshot({ path: "../../screenshots/desktop/settings-learned-spellings.png" });
  await list.getByRole("button", { name: "Delete" }).click();
  await expect(list).toContainText("None yet.");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 round 7: a Yes that fails to store keeps the question; the next Yes stores it (review S6)", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type Obj = Record<string, unknown> & { id: string };
    type Handler = (a: Record<string, unknown>) => unknown;
    const mock = (window as unknown as {
      __tesseract_mock: { getCommand: (c: string) => Handler | undefined; setCommand: (c: string, h: Handler) => void };
    }).__tesseract_mock;
    const get = mock.getCommand("get_object")!;
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return {
        ...o,
        transcriptBy: null,
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Bahut accha hai" }] }] }),
        transcriptOriginal: { text: "बहुत अच्छा है", segments: null },
      };
    });
    const learn = mock.getCommand("learn_spelling")!;
    let calls = 0;
    mock.setCommand("learn_spelling", (a) => {
      calls += 1;
      if (calls === 1) throw new Error("database is locked");
      return learn(a);
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Bahut accha hai").waitFor();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Transcript" }).fill("Bohot accha hai");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const ask = page.getByTestId("memo-spelling-ask");
  await expect(ask).toHaveCount(1);
  await ask.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("Couldn't keep the spelling", { exact: false })).toBeVisible();
  await expect(ask).toHaveCount(1);
  await ask.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("Spelling kept for new memos")).toBeVisible();
  await expect(ask).toHaveCount(0);
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 round 8: a memo whose original no longer matches its words says so and offers nothing", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type Obj = Record<string, unknown> & { id: string };
    type Handler = (a: Record<string, unknown>) => unknown;
    const mock = (window as unknown as {
      __tesseract_mock: { getCommand: (c: string) => Handler | undefined; setCommand: (c: string, h: Handler) => void };
    }).__tesseract_mock;
    const settings = mock.getCommand("get_settings")!;
    mock.setCommand("get_settings", (a) => ({ ...(settings(a) as object), hindiScript: "devanagari" }));
    const get = mock.getCommand("get_object")!;
    // What the desktop serves for a stale original: null, with the mark.
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return {
        ...o,
        transcriptBy: "user",
        transcriptSegments: null,
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Column uthao" }] }] }),
        transcriptOriginal: null,
        transcriptOriginalStale: true,
        transcriptUserEdit: "Column uthao",
        transcriptView: null,
      };
    });
  });
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Column uthao").waitFor();
  await expect(page.getByTestId("memo-original-stale")).toContainText("earlier version of this memo");
  await expect(page.getByTestId("memo-offer-original")).toHaveCount(0);
  await expect(page.getByTestId("memo-script-frozen")).toHaveCount(0);
  await page.screenshot({ path: "../../screenshots/desktop/memo-original-stale.png" });
  expect(await unhandledCommands(page)).toEqual([]);
});

