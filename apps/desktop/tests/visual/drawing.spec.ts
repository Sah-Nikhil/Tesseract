import { expect, open, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.39 (ADR-0057): the Drawing editor shows what Tesseract read in the drawing's picture, loads
 * the photos dropped into it, draws a new picture when it is left with changed shapes, and saves
 * its last strokes when the app closes.
 *
 * The fixture drawing "Sync, drawn" has a box with a word, an arrow and a photo
 * (`src/mock/vault.ts` § Drawings), and a stored reading.
 */

type Handler = (a: Record<string, unknown>) => unknown;
type MockWindow = Window & {
  __tesseract_mock: {
    getCommand: (c: string) => Handler | undefined;
    setCommand: (c: string, h: Handler) => void;
    requestClose: (m: string) => void;
    setDrawingReading: (id: string, r: { reading: string | null; pending: boolean; failed?: boolean }) => void;
    writeFile: (path: string, dataURL: string) => void;
  };
  __calls?: string[];
};

const DRAWING_ID = "obj-draw-sync";

async function openDrawing(page: Page) {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.locator(".board-card").filter({ hasText: "canvas drawing" }).first().dblclick();
  await page.locator(".excalidraw").first().waitFor();
  // Excalidraw is a large lazy chunk; the photo decodes after the first frame.
  await page.waitForTimeout(2000);
}

/** Log the drawing commands as they reach "Rust". */
async function logCalls(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__calls = [];
    for (const cmd of ["update_object", "save_drawing_file", "drawing_picture_source", "save_drawing_picture", "finish_close"]) {
      const real = w.__tesseract_mock.getCommand(cmd)!;
      w.__tesseract_mock.setCommand(cmd, (a) => {
        w.__calls!.push(cmd);
        return real(a);
      });
    }
  });
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as MockWindow).__calls!.slice());
/** How many rectangles the stored scene holds (the fixture has one). */
const storedRectangles = async (page: Page, id = DRAWING_ID) =>
  (JSON.parse(await storedContent(page, id)) as { type: string }[]).filter((e) => e.type === "rectangle" && !(e as { isDeleted?: boolean }).isDeleted).length;
const storedContent = (page: Page, id = DRAWING_ID) =>
  page.evaluate(
    (id) => ((window as unknown as MockWindow).__tesseract_mock.getCommand("get_object")!({ id }) as { content: string }).content,
    id,
  );
const failSaves = (page: Page, fail: boolean) =>
  page.evaluate((fail) => {
    const w = window as unknown as MockWindow & { __realUpdate?: Handler };
    w.__realUpdate ??= w.__tesseract_mock.getCommand("update_object")!;
    const real = w.__realUpdate;
    w.__tesseract_mock.setCommand(
      "update_object",
      fail
        ? () => {
            throw new Error("disk full");
          }
        : real,
    );
  }, fail);
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
/** Excalidraw in view mode: no tool, key or pointer can change the scene. */
const viewMode = (page: Page) => page.locator(".excalidraw.excalidraw--view-mode");

/** Draw a rectangle in an empty part of the canvas (right of the tool's style panel, below the
 *  fixture's shapes). */
async function drawBox(page: Page) {
  await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true });
  await page.mouse.move(700, 560);
  await page.mouse.down();
  await page.mouse.move(800, 620, { steps: 10 });
  // Let Excalidraw take the last move before the button comes up, and finish the box after it:
  // under load a hurried drag ends a few pixels short, which a screenshot then catches. The
  // final position is sent again after two frames, so a coalesced move can't be the last one.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.mouse.move(800, 620);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(250);
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`the drawing editor (${theme})`, () => {
    test.use({ theme });

    test(`v0_39 shows the reading and the photo (${theme})`, async ({ page }) => {
      await openDrawing(page);
      const reading = page.getByRole("region", { name: "What Tesseract read" });
      await expect(reading).toBeVisible();
      // Tidied: the words found and the description, without the model's labels.
      await expect(reading.getByRole("list", { name: "Words found" })).toHaveText("sync");
      await expect(reading).toContainText("A box labelled sync with an arrow pointing to a photo of a desk.");
      await expect(reading).not.toContainText("Words:");
      await expect(reading).not.toContainText("Shows:");
      expect(await unhandledCommands(page)).toEqual([]);
      await expect(page).toHaveScreenshot(`drawing-editor-reading-${theme}.png`);
    });
  });
}

test("v0_39 leaving a changed drawing draws its picture; the reading then waits", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await drawBox(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  // After the last scene save, the picture's source is read and the picture saved. (The startup
  // pass may also have drawn it earlier, partly before the log was installed.)
  await expect
    .poll(
      async () => {
        const c = await calls(page);
        const saved = c.lastIndexOf("update_object");
        const source = c.indexOf("drawing_picture_source", saved + 1);
        return saved >= 0 && source > saved && c.indexOf("save_drawing_picture", source + 1) > source;
      },
      { timeout: 5000 },
    )
    .toBe(true);
  expect(await storedRectangles(page)).toBe(2);
  // Open it again: the new picture waits for its reading.
  await page.locator(".board-card").filter({ hasText: "canvas drawing" }).first().dblclick();
  await expect(page.getByRole("region", { name: "What Tesseract read" })).toContainText("Not read yet");
  expect(await unhandledCommands(page)).toEqual([]);
});

for (const mode of ["quit", "close"] as const) {
  test(`v0_39 a stroke drawn just before ${mode} is saved before the close finishes`, async ({ page }) => {
    await openDrawing(page);
    await logCalls(page);
    await drawBox(page);
    await page.evaluate((m) => (window as unknown as MockWindow).__tesseract_mock.requestClose(m), mode); // inside the 600 ms wait
    await expect.poll(async () => calls(page), { timeout: 4000 }).toContain("finish_close");
    const seen = await calls(page);
    expect(seen.lastIndexOf("update_object")).toBeGreaterThanOrEqual(0);
    expect(seen.lastIndexOf("update_object")).toBeLessThan(seen.indexOf("finish_close"));
    expect(await storedRectangles(page)).toBe(2);
  });
}

test("v0_39 a drawing that won't save stops the quit and says so", async ({ page }) => {
  await openDrawing(page);
  await page.evaluate(() => {
    (window as unknown as MockWindow).__tesseract_mock.setCommand("update_object", () => {
      throw new Error("disk full");
    });
  });
  await drawBox(page);
  // Let the box settle before the close freezes the editor: the screenshot below compares it.
  await page.waitForTimeout(300);
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText('the drawing "Sync, drawn" wasn\'t saved (disk full)', { timeout: 5000 });
  await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Don't quit" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Quit without saving" })).toBeVisible();
  await expect(page).toHaveScreenshot("drawing-quit-question.png");
  await dialog.getByRole("button", { name: "Don't quit" }).click();
  await expect(dialog).toBeHidden();
});

// Fix round 1 (review P1-1): Back waits for the saves; a failure keeps the drawing open.
test("v0_39 Back with a save that fails keeps the drawing open; once it saves, Back leaves", async ({ page }) => {
  await openDrawing(page);
  await failSaves(page, true);
  await drawBox(page);
  await back(page).click();
  await expect(page.getByText("It stays open until it saves")).toBeVisible({ timeout: 4000 });
  await expect(page.locator(".excalidraw")).toBeVisible();
  await failSaves(page, false);
  await back(page).click();
  await expect(page.locator(".board-card").first()).toBeVisible({ timeout: 4000 });
  expect(await storedRectangles(page)).toBe(2);
});

// Fix round 1 (review P1-1): "Leave anyway" keeps the scene; a quit asks until it is stored.
test("v0_39 leaving anyway keeps the unsaved drawing; the quit asks, Try again stores it", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await failSaves(page, true);
  await drawBox(page);
  await back(page).click();
  await page.getByRole("button", { name: "Leave anyway" }).click();
  await expect(page.locator(".board-card").first()).toBeVisible({ timeout: 4000 });
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText('the drawing "Sync, drawn" wasn\'t saved', { timeout: 5000 });
  await failSaves(page, false);
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => calls(page), { timeout: 5000 }).toContain("finish_close");
  expect(await storedRectangles(page)).toBe(2);
});

// Fix round 1 (review P1-2): the close's lock freezes the editor until the close ends.
test("v0_39 a close puts the drawing in view mode; Don't quit gives it back", async ({ page }) => {
  await openDrawing(page);
  await failSaves(page, true);
  await drawBox(page);
  await expect(viewMode(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await expect(viewMode(page)).toHaveCount(1);
  await dialog.getByRole("button", { name: "Don't quit" }).click();
  await expect(viewMode(page)).toHaveCount(0);
});

// Fix round 1 (review P1-3): opening a new drawing from a drawing mounts a new editor; Back
// returns to the first with its own scene, and neither scene lands in the other drawing.
test("v0_39 A, then a new drawing B, then Back: each keeps its own scene", async ({ page }) => {
  await openDrawing(page);
  const before = await storedContent(page);
  await page.locator(".excalidraw").click({ position: { x: 900, y: 450 } });
  await page.keyboard.press("Control+Shift+N");
  // B: a new, empty drawing (no reading strip, no fixture shapes).
  await expect(page.getByRole("region", { name: "What Tesseract read" })).toHaveCount(0, { timeout: 5000 });
  const bId = await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const list = w.__tesseract_mock.getCommand("list_objects")!({ objectType: "canvas_drawing" }) as { id: string }[];
    return list[0].id;
  });
  expect(bId).not.toBe(DRAWING_ID);
  await page.waitForTimeout(800);
  await drawBox(page);
  await back(page).click();
  // A again (it has a reading strip; B has none). Handing A's editor over when B opened saved
  // A's scene and drew its picture, so its reading now waits ("Not read yet").
  await expect(page.getByRole("region", { name: "What Tesseract read" })).toBeVisible({ timeout: 5000 });
  expect(await storedRectangles(page, bId)).toBe(1);
  expect(await storedContent(page, bId)).not.toContain("el-word");
  const a = JSON.parse(await storedContent(page)) as { id: string }[];
  expect(a.map((e) => e.id).sort()).toEqual((JSON.parse(before) as { id: string }[]).map((e) => e.id).sort());
});

// Fix round 1 (review P3-1): a reading that arrives while the drawing is open replaces "Not read
// yet" without reloading the scene (the undo history survives).
test("v0_39 an open drawing's reading arrives without a reload", async ({ page }) => {
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const w = window as unknown as MockWindow & { __readingReady?: boolean };
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      const real = w.__tesseract_mock.getCommand("get_object")!;
      w.__tesseract_mock.setCommand("get_object", (a) => {
        const row = real(a) as Record<string, unknown> | null;
        if (!row || row.type !== "canvas_drawing") return row;
        return w.__readingReady
          ? { ...row, drawingReading: "Words:\nhouse\nShows: A small house.", drawingReadingPending: false }
          : { ...row, drawingReading: null, drawingReadingPending: true };
      });
    }, 0);
  });
  await openDrawing(page);
  const strip = page.getByRole("region", { name: "What Tesseract read" });
  await expect(strip).toContainText("Not read yet");
  await drawBox(page);
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeEnabled();
  await page.evaluate(() => ((window as unknown as { __readingReady: boolean }).__readingReady = true));
  await expect(strip).toContainText("A small house.", { timeout: 8000 });
  await expect(strip.getByRole("list", { name: "Words found" })).toHaveText("house");
  await expect(undo).toBeEnabled();
});

// --- Fix round 2 -----------------------------------------------------------------------------

type GateWindow = MockWindow & { __held?: Record<string, (() => void)[]>; __args?: { cmd: string; id: unknown }[] };

/** Hold a command's answer (for one drawing id, or all) until `release`. */
async function hold(page: Page, cmd: string, id?: string) {
  await page.evaluate(
    ([cmd, id]) => {
      const w = window as unknown as GateWindow;
      w.__held ??= {};
      const queue: (() => void)[] = (w.__held[cmd] = []);
      const real = w.__tesseract_mock.getCommand(cmd)!;
      w.__tesseract_mock.setCommand(cmd, (a) => {
        const target = a.id ?? a.drawingId;
        if (id && target !== id) return real(a);
        return new Promise((resolve, reject) =>
          queue.push(() => {
            try {
              resolve(real(a));
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          }),
        );
      });
    },
    [cmd, id ?? ""] as const,
  );
}
async function release(page: Page, cmd: string) {
  await page.evaluate((cmd) => {
    const w = window as unknown as GateWindow;
    for (const go of w.__held?.[cmd]?.splice(0) ?? []) go();
  }, cmd);
}
/** Log one command's calls with their drawing id. */
async function logArgs(page: Page, cmd: string) {
  await page.evaluate((cmd) => {
    const w = window as unknown as GateWindow;
    w.__args ??= [];
    const real = w.__tesseract_mock.getCommand(cmd)!;
    w.__tesseract_mock.setCommand(cmd, (a) => {
      w.__args!.push({ cmd, id: a.id ?? a.drawingId });
      return real(a);
    });
  }, cmd);
}
const argsOf = (page: Page, cmd: string, id: string) =>
  page.evaluate(
    ([cmd, id]) => ((window as unknown as GateWindow).__args ?? []).filter((x) => x.cmd === cmd && x.id === id).length,
    [cmd, id] as const,
  );
/** Focus the canvas (Excalidraw's keys only work with focus inside it). */
const focusCanvas = (page: Page) => page.locator(".excalidraw").click({ position: { x: 950, y: 430 } });
const strip = (page: Page) => page.getByRole("region", { name: "What Tesseract read" });
/** Open the fixture drawing again from the Inbox (a new drawing B may have its own card). */
const reopen = (page: Page) => page.locator(`.board-card[data-card-id="${DRAWING_ID}"]`).dblclick();

/** A generated PNG (a flat colour), as a File inside the page. Distinct colours are distinct
 *  photos (distinct ids). */
const MAKE_PHOTO = `async (rgb) => {
  const c = document.createElement("canvas");
  c.width = 120;
  c.height = 80;
  const g = c.getContext("2d");
  g.fillStyle = rgb;
  g.fillRect(0, 0, 120, 80);
  const blob = await new Promise((r) => c.toBlob((b) => r(b), "image/png"));
  return new File([blob], "photo.png", { type: "image/png" });
}`;

/** Drop a generated PNG on the canvas at (x, y), as a person dragging a photo in would. */
async function dropPhoto(page: Page, at = { x: 760, y: 600 }, rgb = "rgb(120,160,200)") {
  await page.evaluate(
    async ([make, at, rgb]) => {
      const file = (await ((0, eval)(make) as (rgb: string) => Promise<File>)(rgb));
      const dt = new DataTransfer();
      dt.items.add(file);
      const target = document.querySelector(".excalidraw .excalidraw__canvas.interactive") ?? document.querySelector(".excalidraw")!;
      target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
    },
    [MAKE_PHOTO, at, rgb] as const,
  );
}

/** Hold every `save_drawing_file` until `releaseStores` (the photo's store, before it is placed). */
async function holdStores(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __storeGate: (() => void)[]; __holdStores: boolean };
    w.__storeGate = [];
    w.__holdStores = true;
    const real = w.__tesseract_mock.getCommand("save_drawing_file")!;
    w.__tesseract_mock.setCommand("save_drawing_file", async (a) => {
      if (w.__holdStores) await new Promise<void>((r) => w.__storeGate.push(r));
      return real(a);
    });
  });
}
const releaseStores = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __storeGate: (() => void)[]; __holdStores: boolean };
    w.__holdStores = false;
    for (const go of w.__storeGate.splice(0)) go();
  });

// Fix round 4 (stored first, then placed): a quit while a dropped photo is still being stored
// waits for it; the photo is placed only once stored, and the quit then saves it with the scene.
test("v0_39 a quit while a dropped photo is still being stored waits, then keeps the photo", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await holdStores(page);
  await dropPhoto(page);
  await page.waitForTimeout(500);
  expect(await newImages(page)).toEqual([]); // not on the canvas before it is stored
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  await page.waitForTimeout(1500);
  expect(await calls(page)).not.toContain("finish_close"); // the quit waits for the photo
  await releaseStores(page);
  await expect.poll(async () => calls(page), { timeout: 8000 }).toContain("finish_close");
  const images = await newImages(page);
  expect(images.length).toBe(1);
  expect(await storedPhoto(page, images[0].fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
});

// Review R3: Back on A, then B opened while A's save is held. When A's save lands, nothing pops
// B, and A's picture is drawn exactly once (by the owner that took A's saver).
test("v0_39 a late Back from A doesn't close B; A's picture is drawn once", async ({ page }) => {
  await openDrawing(page);
  await logArgs(page, "drawing_picture_source");
  await hold(page, "update_object", DRAWING_ID);
  await drawBox(page);
  await back(page).click();
  await expect(page.getByText("Saving…")).toBeVisible();
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 }); // B is open
  await release(page, "update_object");
  await page.waitForTimeout(2500);
  await expect(page.locator(".excalidraw")).toBeVisible(); // still B
  await expect(strip(page)).toHaveCount(0);
  await expect(page.getByText("It stays open until it saves")).toHaveCount(0);
  expect(await storedRectangles(page)).toBe(2);
  expect(await argsOf(page, "drawing_picture_source", DRAWING_ID)).toBe(1);
});

// Review R12: reopening a drawing whose left editor's save hasn't answered keeps Back available,
// says so after a while, and the original save still lands afterwards.
test("v0_39 reopening while the last save hangs: Back stays, the wait is told, the save still lands", async ({ page }) => {
  await openDrawing(page);
  await hold(page, "update_object", DRAWING_ID);
  await drawBox(page);
  await focusCanvas(page);
  await page.keyboard.press("Control+Shift+N"); // A is handed over with its save held
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 });
  await page.waitForTimeout(800);
  await back(page).click(); // back from B to A: A waits for its own left editor
  await expect(page.getByRole("status")).toContainText("Still saving this drawing", { timeout: 5000 });
  const backButton = page.getByRole("button", { name: "Back" });
  await expect(backButton).toBeVisible();
  await expect(page.getByRole("status")).toContainText("you can go back", { timeout: 8000 });
  await backButton.click();
  await expect(page.locator(".board-card").first()).toBeVisible({ timeout: 4000 });
  await release(page, "update_object");
  await expect.poll(async () => storedRectangles(page), { timeout: 4000 }).toBe(2);
  await reopen(page);
  await expect(strip(page)).toBeVisible({ timeout: 5000 });
});

// Review R13: Excalidraw's own view mode (Alt+R) works, and a cancelled quit gives back the mode
// the user had, not edit mode.
for (const theme of ["dark", "light"] as const) {
  test.describe(`view mode across a cancelled quit (${theme})`, () => {
    test.use({ theme });
    test(`v0_39 Alt+R works before and after a cancelled quit, and the user's view mode is kept (${theme})`, async ({ page }) => {
      await openDrawing(page);
      await failSaves(page, true);
      await drawBox(page);
      await focusCanvas(page);
      await page.keyboard.press("Alt+r");
      await expect(viewMode(page)).toHaveCount(1); // the user's own view mode
      await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible({ timeout: 5000 });
      await dialog.getByRole("button", { name: "Don't quit" }).click();
      await expect(dialog).toBeHidden();
      await expect(viewMode(page)).toHaveCount(1); // still view mode, as the user left it
      await page.mouse.move(10, 700);
      await expect(page).toHaveScreenshot(`drawing-view-mode-after-cancel-${theme}.png`);
      await focusCanvas(page);
      await page.keyboard.press("Alt+r");
      await expect(viewMode(page)).toHaveCount(0); // and Alt+R still works
    });
  });
}

// Review R6: the drawing is reopened before its leave render saved the new picture; the open
// editor follows that picture's reading when it comes, without reloading the scene.
test("v0_39 reopened before its picture is saved, the editor still gets the new reading", async ({ page }) => {
  await openDrawing(page);
  await hold(page, "save_drawing_picture", DRAWING_ID);
  await drawBox(page);
  await back(page).click();
  await expect(page.locator(".board-card").first()).toBeVisible({ timeout: 4000 });
  await reopen(page);
  await expect(strip(page)).toContainText("Not read yet", { timeout: 5000 });
  await focusCanvas(page);
  await page.keyboard.press("Control+=");
  const zoom = page.getByRole("button", { name: /Reset zoom|%/ }).first();
  const zoomBefore = await zoom.textContent();
  await release(page, "save_drawing_picture");
  await page.waitForTimeout(500);
  await page.evaluate(
    (id) =>
      (window as unknown as MockWindow).__tesseract_mock.setDrawingReading(id, {
        reading: "Words:\nhouse\nShows: A small house.",
        pending: false,
      }),
    DRAWING_ID,
  );
  await expect(strip(page)).toContainText("A small house.", { timeout: 9000 });
  expect(await zoom.textContent()).toBe(zoomBefore); // the scene wasn't reloaded
});

// Review R15: a reading that failed for good says so, and stops asking.
for (const theme of ["dark", "light"] as const) {
  test.describe(`a failed reading (${theme})`, () => {
    test.use({ theme });
    test(`v0_39 a failed reading shows "Couldn't read this drawing" and isn't polled (${theme})`, async ({ page }) => {
      await page.addInitScript(() => {
        const install = window.setInterval(() => {
          const w = window as unknown as MockWindow & { __gets?: number };
          if (!w.__tesseract_mock) return;
          window.clearInterval(install);
          w.__gets = 0;
          const real = w.__tesseract_mock.getCommand("get_object")!;
          w.__tesseract_mock.setCommand("get_object", (a) => {
            const row = real(a) as Record<string, unknown> | null;
            if (!row || row.type !== "canvas_drawing") return row;
            w.__gets!++;
            return { ...row, drawingReading: null, drawingReadingPending: false, drawingReadingFailed: true };
          });
        }, 0);
      });
      await openDrawing(page);
      await expect(strip(page)).toContainText("Couldn't read this drawing");
      await expect(strip(page)).not.toContainText("Not read yet");
      const gets = await page.evaluate(() => (window as unknown as { __gets: number }).__gets);
      await page.waitForTimeout(5000); // longer than one poll
      expect(await page.evaluate(() => (window as unknown as { __gets: number }).__gets)).toBe(gets);
      await expect(page).toHaveScreenshot(`drawing-reading-failed-${theme}.png`);
    });
  });
}

// Review R9: a photo that downloads but doesn't decode fails the picture (none saved); with good
// bytes under the same file id, the picture is saved.
test("v0_39 an undecodable photo fails the picture; good bytes under the same id then pass", async ({ page }) => {
  const path = "C:/Vault/attachments/drawing-desk-photo.svg";
  await openDrawing(page);
  await logCalls(page);
  await page.evaluate((p) => (window as unknown as MockWindow).__tesseract_mock.writeFile(p, `data:image/svg+xml;base64,${btoa("truncated garbage")}`), path);
  await drawBox(page);
  await back(page).click();
  await expect.poll(async () => (await calls(page)).filter((c) => c === "drawing_picture_source").length, { timeout: 5000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(await calls(page)).not.toContain("save_drawing_picture");
  await page.evaluate(
    (p) =>
      (window as unknown as MockWindow).__tesseract_mock.writeFile(
        p,
        `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="gray"/></svg>')}`,
      ),
    path,
  );
  await reopen(page);
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(1200);
  await back(page).click();
  await expect.poll(async () => calls(page), { timeout: 6000 }).toContain("save_drawing_picture");
});

// --- Fix round 3 -----------------------------------------------------------------------------

/** The live image elements of a drawing's stored scene other than the fixture's photo. */
const newImages = async (page: Page, id = DRAWING_ID) =>
  (JSON.parse(await storedContent(page, id)) as { id: string; type: string; fileId: string | null; isDeleted?: boolean }[]).filter(
    (e) => e.type === "image" && !e.isDeleted && e.id !== "el-photo",
  );
/** A stored photo's bytes, as `convertFileSrc` serves them (the start of the data URL). */
const storedPhoto = (page: Page, fileId: string, id = DRAWING_ID) =>
  page.evaluate(
    ([id, fileId]) => {
      const w = window as unknown as MockWindow & { __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string } };
      const rows = w.__tesseract_mock.getCommand("drawing_files")!({ drawingId: id }) as { fileId: string; filePath: string }[];
      const row = rows.find((r) => r.fileId === fileId);
      return row ? w.__TAURI_INTERNALS__.convertFileSrc(row.filePath).slice(0, 40) : null;
    },
    [id, fileId] as const,
  );

// --- Fix round 4: photos are stored first, then placed ------------------------------------

type Img = { id: string; type: string; fileId: string | null; x: number; y: number; width: number; height: number; isDeleted?: boolean };
const centre = (e: Img) => ({ x: e.x + e.width / 2, y: e.y + e.height / 2 });
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });

// Review r3 G1: two different photos dropped, then Back at once: both are stored and placed where
// they were dropped, and reopening shows both.
test("v0_39 two photos dropped, then Back at once: both files and places survive reopening", async ({ page }) => {
  await openDrawing(page);
  await dropPhoto(page, { x: 700, y: 560 }, "rgb(200,60,60)");
  await dropPhoto(page, { x: 900, y: 640 }, "rgb(60,160,90)");
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  await expect.poll(async () => (await newImages(page)).length, { timeout: 8000 }).toBe(2);
  const images = (await newImages(page)) as unknown as Img[];
  expect(new Set(images.map((e) => e.fileId)).size).toBe(2);
  for (const e of images) expect(await storedPhoto(page, e.fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
  // Dropped 200 px right and 80 px down of each other (the editor opens at zoom 100%).
  const [a, b] = images.map(centre).sort((p, q) => p.x - q.x);
  expect(Math.round(b.x - a.x)).toBe(200);
  expect(Math.round(b.y - a.y)).toBe(80);
  await reopen(page);
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(1500);
  expect(((await newImages(page)) as unknown as Img[]).map((e) => [e.fileId, e.x, e.y]).sort()).toEqual(
    images.map((e) => [e.fileId, e.x, e.y]).sort(),
  );
});

// Review r3 G2: a photo that can't be stored is never placed: a toast says so, the drawing is
// unchanged.
test("v0_39 a photo that can't be stored: 'Couldn't add photo', and the drawing is unchanged", async ({ page }) => {
  await openDrawing(page);
  const before = await storedContent(page);
  await page.evaluate(() =>
    (window as unknown as MockWindow).__tesseract_mock.setCommand("save_drawing_file", () => {
      throw new Error("disk full");
    }),
  );
  await dropPhoto(page);
  await expect(toast(page, "Couldn't add photo")).toBeVisible({ timeout: 5000 });
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  expect(await newImages(page)).toEqual([]);
  expect(await storedContent(page)).toBe(before);
});

/** A PNG carrying an Excalidraw scene, as "Export → embed scene" writes one: a tEXt chunk keyed
 *  `application/vnd.excalidraw+json` right after IHDR, with its CRC. */
async function dropScenePng(page: Page, thenBack = false) {
  await page.evaluate(async ([make, thenBack]) => {
    const photo = (await ((0, eval)(make) as (rgb: string) => Promise<File>)("rgb(240,240,240)"));
    const png = new Uint8Array(await photo.arrayBuffer());
    const scene = JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "test",
      elements: [{ id: "emb-rect", type: "rectangle", x: 0, y: 0, width: 160, height: 90, strokeColor: "#1e1e1e", backgroundColor: "transparent" }],
      appState: {},
      files: {},
    });
    const data = new TextEncoder().encode(`application/vnd.excalidraw+json\0${scene}`);
    const typed = new Uint8Array([...new TextEncoder().encode("tEXt"), ...data]);
    let crc = -1;
    for (const byte of typed) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ -1) >>> 0;
    const chunk = new Uint8Array(12 + data.length);
    const v = new DataView(chunk.buffer);
    v.setUint32(0, data.length);
    chunk.set(typed, 4);
    v.setUint32(8 + data.length, crc);
    const afterIhdr = 8 + 25;
    const out = new Uint8Array([...png.subarray(0, afterIhdr), ...chunk, ...png.subarray(afterIhdr)]);
    const dt = new DataTransfer();
    dt.items.add(new File([out], "drawing.png", { type: "image/png" }));
    const target = document.querySelector(".excalidraw .excalidraw__canvas.interactive")!;
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: 760, clientY: 600, bubbles: true, cancelable: true }));
    // Back in the same task as the drop, before the drawing image has loaded (review r4 N3).
    if (thenBack) [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Back")!.click();
  }, [MAKE_PHOTO, thenBack] as const);
}

/** Every drawing's content as `update_object` writes it, newest last. */
async function logContents(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __contents: { id: string; content: string }[] };
    w.__contents = [];
    const real = w.__tesseract_mock.getCommand("update_object")!;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      const patch = a.patch as { content?: string };
      if (patch.content !== undefined) w.__contents.push({ id: a.id as string, content: patch.content });
      return real(a);
    });
  });
}
const contentsOf = (page: Page) => page.evaluate(() => (window as unknown as { __contents: { id: string; content: string }[] }).__contents.slice());

// Review r3 G3: a PNG exported from Excalidraw with its scene is a drawing, not a photo: dropped
// on an empty drawing it loads as editable shapes, and no photo is stored.
test("v0_39 a PNG carrying a drawing loads as editable shapes, not a photo", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await logContents(page);
  await focusCanvas(page);
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 });
  await page.waitForTimeout(1500);
  await dropScenePng(page);
  await page.waitForTimeout(1500);
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  const writes = (await contentsOf(page)).filter((w) => w.id !== DRAWING_ID);
  expect(writes.length).toBeGreaterThan(0);
  const last = JSON.parse(writes[writes.length - 1].content) as { type: string; isDeleted?: boolean }[];
  expect(last.filter((e) => !e.isDeleted).map((e) => e.type)).toEqual(["rectangle"]);
  expect(await calls(page)).not.toContain("save_drawing_file");
});

// Fix round 4: another drawing opened (Ctrl+Shift+N) right after a drop, while the photo is
// still being stored: A's left editor places it once stored; reopening A shows it.
test("v0_39 Ctrl+Shift+N right after a drop: A keeps the photo", async ({ page }) => {
  await openDrawing(page);
  await holdStores(page);
  await dropPhoto(page);
  await focusCanvas(page);
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 }); // B is open
  await releaseStores(page);
  await expect.poll(async () => (await newImages(page)).length, { timeout: 10000 }).toBe(1);
  const [img] = await newImages(page);
  expect(await storedPhoto(page, img.fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
  await back(page).click();
  await expect(strip(page)).toBeVisible({ timeout: 8000 }); // A reopens
});

// Review r3 G5: an image whose photo was never stored (old data) is a placeholder: Back, a quit
// and reopening all go through.
test("v0_39 a photo the drawing never had stored doesn't lock Back, a quit or reopening", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.evaluate((id) => {
    const w = window as unknown as MockWindow;
    const get = w.__tesseract_mock.getCommand("get_object")!;
    const els = JSON.parse((get({ id }) as { content: string }).content) as Record<string, unknown>[];
    const legacy = (eid: string, fileId: string | null, x: number) => ({
      id: eid, type: "image", fileId, status: "saved", x, y: 300, width: 80, height: 60, angle: 0, strokeColor: "transparent",
      backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100,
      groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null,
      updated: 1, link: null, locked: false, scale: [1, 1], crop: null,
    });
    void w.__tesseract_mock.getCommand("update_object")!({
      id,
      patch: { content: JSON.stringify([...els, legacy("el-lost", "never-stored", 0), legacy("el-null", null, 120)]) },
    });
  }, DRAWING_ID);
  await reopen(page);
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(2000);
  await logCalls(page);
  await drawBox(page);
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 5000 });
  await reopen(page);
  await expect(strip(page)).toBeVisible({ timeout: 5000 });
  await page.waitForTimeout(1500);
  await drawBox(page);
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  await expect.poll(async () => calls(page), { timeout: 5000 }).toContain("finish_close");
  await expect(page.getByText("Quit without saving")).toHaveCount(0);
});

// Fix round 4: a pasted image is stored, then placed under the pointer; a paste with the pointer
// off the canvas (as Excalidraw ignores it) adds nothing.
test("v0_39 a pasted photo over the canvas is added; one pasted off the canvas isn't", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  const paste = (rgb: string) =>
    page.evaluate(
      async ([make, rgb]) => {
        const dt = new DataTransfer();
        dt.items.add((await ((0, eval)(make) as (rgb: string) => Promise<File>)(rgb)));
        document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      },
      [MAKE_PHOTO, rgb] as const,
    );
  await back(page).hover(); // pointer over the header, not the canvas
  await paste("rgb(10,20,30)");
  await page.waitForTimeout(1200);
  expect(await calls(page)).not.toContain("save_drawing_file");
  await page.mouse.move(760, 600);
  await paste("rgb(30,20,10)");
  await expect.poll(async () => (await calls(page)).includes("save_drawing_file"), { timeout: 5000 }).toBe(true);
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  expect((await newImages(page)).length).toBe(1);
});

// Fix round 4: "Add photo" replaces Excalidraw's image tool; Excalidraw's own is gone.
test("v0_39 'Add photo' adds a chosen photo; Excalidraw's own image tool is hidden", async ({ page }) => {
  await openDrawing(page);
  await expect(page.locator('[data-testid="toolbar-image"]')).toHaveCount(0);
  const bytes = await page.evaluate(async (make) => {
    const f = (await ((0, eval)(make) as (rgb: string) => Promise<File>)("rgb(90,90,200)"));
    return Array.from(new Uint8Array(await f.arrayBuffer()));
  }, MAKE_PHOTO);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add photo" }).click();
  await (await chooser).setFiles({ name: "chosen.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
  await page.waitForTimeout(1000);
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  expect((await newImages(page)).length).toBe(1);
});

// Review r2 F1: leaving a drawing the moment it opens (before Excalidraw's first change) never
// writes a scene without its shapes.
test("v0_39 leaving at once never writes an emptied scene", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __writes?: string[] };
    w.__writes = [];
    const real = w.__tesseract_mock.getCommand("update_object")!;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      const patch = a.patch as { content?: string };
      if (a.id === "obj-draw-sync" && patch.content !== undefined) w.__writes!.push(patch.content);
      return real(a);
    });
  });
  await reopen(page);
  await page.locator(".excalidraw").first().waitFor();
  await page.keyboard.press("Control+Shift+N"); // straight on to a new drawing
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 });
  await page.waitForTimeout(1500);
  const writes = await page.evaluate(() => (window as unknown as { __writes: string[] }).__writes);
  for (const w of writes) expect(w).toContain("el-box");
  const stored = await storedContent(page);
  for (const id of ["el-box", "el-word", "el-arrow", "el-photo"]) expect(stored).toContain(id);
});

// Review r2 F12: the export's own load of a photo fails after the preflight decode passed: no
// picture is saved. With the load working again, it is.
test("v0_39 a photo that fails to load inside the export leaves no picture", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __failPhotoLoad?: number; __photoLoads?: number };
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...desc,
      set(this: HTMLImageElement, v: string) {
        if (w.__failPhotoLoad && v.startsWith("data:image/svg+xml;base64,")) {
          w.__photoLoads = (w.__photoLoads ?? 0) + 1;
          if (w.__photoLoads === w.__failPhotoLoad) v = "data:image/png;base64,AAAA"; // this load fails
        }
        desc.set!.call(this, v);
      },
    });
  });
  await openDrawing(page);
  await logCalls(page);
  await drawBox(page);
  // From now: the 1st photo load (the preflight decode) works, the 2nd (the export's) fails.
  await page.evaluate(() => Object.assign(window, { __failPhotoLoad: 2, __photoLoads: 0 }));
  await back(page).click();
  await expect.poll(async () => (await calls(page)).filter((c) => c === "drawing_picture_source").length, { timeout: 5000 }).toBeGreaterThan(0);
  await page.waitForTimeout(2000);
  expect(await page.evaluate(() => (window as unknown as { __photoLoads: number }).__photoLoads)).toBeGreaterThanOrEqual(2);
  expect(await calls(page)).not.toContain("save_drawing_picture");
  await page.evaluate(() => Object.assign(window, { __failPhotoLoad: 0 }));
  await reopen(page);
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(1200);
  await back(page).click();
  await expect.poll(async () => calls(page), { timeout: 6000 }).toContain("save_drawing_picture");
});

// Review r2 F16 (and contract A): "Couldn't read this drawing" stays without polling; when the
// caption is queued again and then done, Rust's signal brings the strip along, scene untouched.
test("v0_39 failed, retried, then read: the open strip follows Rust's signal, no polling while failed", async ({ page }) => {
  await openDrawing(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __gets?: number };
    w.__gets = 0;
    const real = w.__tesseract_mock.getCommand("get_object")!;
    w.__tesseract_mock.setCommand("get_object", (a) => {
      w.__gets!++;
      return real(a);
    });
  });
  const set = (r: { reading: string | null; pending: boolean; failed?: boolean }) =>
    page.evaluate(([id, r]) => (window as unknown as MockWindow).__tesseract_mock.setDrawingReading(id, r), [DRAWING_ID, r] as const);
  await set({ reading: null, pending: false, failed: true });
  await expect(strip(page)).toContainText("Couldn't read this drawing", { timeout: 4000 });
  const gets = await page.evaluate(() => (window as unknown as { __gets: number }).__gets);
  await page.waitForTimeout(5000);
  expect(await page.evaluate(() => (window as unknown as { __gets: number }).__gets)).toBe(gets); // no polling
  await set({ reading: null, pending: true }); // "Retry failed"
  await expect(strip(page)).toContainText("Not read yet", { timeout: 4000 });
  await set({ reading: "Words:\nhouse\nShows: A small house.", pending: false }); // caption done
  await expect(strip(page)).toContainText("A small house.", { timeout: 4000 });
});

// --- Fix round 5: drops from the OS, the size cap, a drawing image left at once ------------

type DropWindow = MockWindow & {
  __tesseract_mock: { emit: (event: string, payload: unknown) => void };
  __readPaths: string[];
  __imports: number;
};

/** Answer `read_dropped_photo` with a generated PNG per path (others fail as missing), and
 *  count the Canvas imports (`import_files_to_vault`). */
async function servePhotos(page: Page, colours: Record<string, string>) {
  await page.evaluate(
    async ([make, colours]) => {
      const w = window as unknown as DropWindow;
      const bytes: Record<string, ArrayBuffer> = {};
      for (const [path, rgb] of Object.entries(colours)) {
        bytes[path] = await (await ((0, eval)(make) as (rgb: string) => Promise<File>)(rgb)).arrayBuffer();
      }
      w.__readPaths = [];
      w.__tesseract_mock.setCommand("read_dropped_photo", (a) => {
        w.__readPaths.push(a.path as string);
        const b = bytes[a.path as string];
        if (!b) throw new Error("no such file");
        return b.slice(0);
      });
      w.__imports = 0;
      const real = w.__tesseract_mock.getCommand("import_files_to_vault")!;
      w.__tesseract_mock.setCommand("import_files_to_vault", (a) => {
        w.__imports += 1;
        return real(a);
      });
    },
    [MAKE_PHOTO, colours] as const,
  );
}
/** Drop files from Explorer as Tauri reports it: paths, and a position in physical pixels. */
const osDrop = (page: Page, paths: string[], at: { x: number; y: number }) =>
  page.evaluate(
    ([paths, at]) => {
      const dpr = window.devicePixelRatio || 1;
      (window as unknown as DropWindow).__tesseract_mock.emit("tauri://drag-drop", { paths, position: { x: at.x * dpr, y: at.y * dpr } });
    },
    [paths, at] as const,
  );
const dropState = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as DropWindow;
    return { read: w.__readPaths.slice(), imports: w.__imports };
  });

// Fix round 5: with `dragDropEnabled` on, a file dragged in from Explorer reaches the app only as
// Tauri's drop event. The editor reads the image through Rust, stores it, then places it where it
// was let go; other files are named; the Inbox behind it imports nothing. Back on the Inbox, the
// same drop is the Canvas's again.
test("v0_39 a photo dropped from Explorer is stored and placed; other files are named; the Inbox imports nothing", async ({ page }) => {
  await openDrawing(page);
  await servePhotos(page, { [String.raw`C:\Pics\cat.png`]: "rgb(60,90,200)" });
  await dropPhoto(page, { x: 700, y: 560 }, "rgb(200,60,60)"); // an HTML drop, for the position
  await osDrop(page, [String.raw`C:\Pics\cat.png`, String.raw`C:\Docs\notes.pdf`], { x: 900, y: 640 });
  await expect(toast(page, "Not added: notes.pdf")).toBeVisible({ timeout: 5000 });
  await expect.poll(async () => (await newImages(page)).length, { timeout: 8000 }).toBe(2);
  const images = (await newImages(page)) as unknown as Img[];
  for (const e of images) expect(await storedPhoto(page, e.fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
  const [a, b] = images.map(centre).sort((p, q) => p.x - q.x);
  expect(Math.round(b.x - a.x)).toBe(200); // physical px ÷ devicePixelRatio → client → scene
  expect(Math.round(b.y - a.y)).toBe(80);
  expect(await dropState(page)).toEqual({ read: [String.raw`C:\Pics\cat.png`], imports: 0 });
  await back(page).click();
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  await page.waitForTimeout(500);
  await osDrop(page, [String.raw`C:\Pics\cat.png`], { x: 600, y: 400 });
  await expect.poll(async () => (await dropState(page)).imports, { timeout: 5000 }).toBe(1);
});

// Review r4 N1: a photo heavier than Excalidraw's 4 MiB once resized (an SVG keeps its bytes) is
// refused with a toast, and nothing is stored.
test("v0_39 a photo over 4 MB is refused: 'Couldn't add photo', nothing stored", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await page.evaluate(() => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="red"/><!--${"x".repeat(4 * 1024 * 1024)}--></svg>`;
    const dt = new DataTransfer();
    dt.items.add(new File([svg], "huge.svg", { type: "image/svg+xml" }));
    const target = document.querySelector(".excalidraw .excalidraw__canvas.interactive")!;
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: 760, clientY: 600, bubbles: true, cancelable: true }));
  });
  await expect(toast(page, "Couldn't add photo")).toBeVisible({ timeout: 8000 });
  await expect(toast(page, "larger than 4 MB")).toBeVisible();
  expect(await calls(page)).not.toContain("save_drawing_file");
  expect(await newImages(page)).toEqual([]);
});

// Review r4 N3: a drawing image dropped and Back pressed in the same task, before it has loaded:
// the load is the editor's own and tracked, so Back waits for it and the shapes are saved.
test("v0_39 a PNG carrying a drawing, then Back at once: the shapes are saved", async ({ page }) => {
  await openDrawing(page);
  await logContents(page);
  await focusCanvas(page);
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0, { timeout: 5000 });
  await page.waitForTimeout(1500);
  await dropScenePng(page, true);
  await expect(strip(page)).toBeVisible({ timeout: 8000 }); // B's Back finished: A is open again
  const writes = (await contentsOf(page)).filter((w) => w.id !== DRAWING_ID);
  expect(writes.length).toBeGreaterThan(0);
  const last = JSON.parse(writes[writes.length - 1].content) as { type: string; isDeleted?: boolean }[];
  expect(last.filter((e) => !e.isDeleted).map((e) => e.type)).toEqual(["rectangle"]);
});


// Review r4 N4a: once Back has begun saving, a dropped photo isn't taken (it would land in a saver
// nobody holds once Back leaves).
test("v0_39 a photo dropped while Back is saving is not taken", async ({ page }) => {
  await openDrawing(page);
  await drawBox(page);
  await logCalls(page);
  await hold(page, "update_object", DRAWING_ID);
  await back(page).click();
  await page.waitForTimeout(300);
  await dropPhoto(page);
  await page.waitForTimeout(800);
  await release(page, "update_object");
  await expect(page.locator(".excalidraw")).toHaveCount(0, { timeout: 8000 });
  await page.waitForTimeout(500);
  expect(await calls(page)).not.toContain("save_drawing_file");
  expect(await newImages(page)).toEqual([]);
});

// Review r4 (stored but never placed): the editor reads only the photos its scene refers to, so a
// photo stored but never placed costs disk, not memory, each time the drawing opens.
test("v0_39 opening a drawing reads only the photos its scene refers to", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.evaluate((id) => {
    const w = window as unknown as MockWindow & {
      __read: string[];
      __TAURI_INTERNALS__: { convertFileSrc: (p: string, protocol?: string) => string };
    };
    // A photo stored for the drawing that no element points at (an insert cut short).
    w.__tesseract_mock.getCommand("save_drawing_file")!({ drawingId: id, fileId: "orphan", mimeType: "image/png", bytes: [137, 80, 78, 71] });
    w.__read = [];
    const real = w.__TAURI_INTERNALS__.convertFileSrc;
    w.__TAURI_INTERNALS__.convertFileSrc = (p, protocol) => (w.__read.push(p), real(p, protocol));
  }, DRAWING_ID);
  await page.locator(".board-card").filter({ hasText: "canvas drawing" }).first().dblclick();
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(2000);
  const read = await page.evaluate(() => (window as unknown as { __read: string[] }).__read.slice());
  expect(read.some((p) => p.includes("drawing-desk-photo"))).toBe(true); // the scene's photo
  expect(read.some((p) => p.includes("orphan"))).toBe(false);
});

// --- Fix round 6 -----------------------------------------------------------------------------

// Review r5 F5: a quit while a photo dropped from Explorer is still being read through Rust waits
// for it (the drop is tracked by the saver); once the read returns, the photo is stored, placed,
// and saved before the app closes.
test("v0_39 a quit while a dropped Explorer photo is still being read waits, then keeps the photo", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  await servePhotos(page, { [String.raw`C:\Pics\held.png`]: "rgb(30,160,90)" });
  await hold(page, "read_dropped_photo");
  await osDrop(page, [String.raw`C:\Pics\held.png`], { x: 900, y: 640 });
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.requestClose("quit"));
  await page.waitForTimeout(1500);
  expect(await calls(page)).not.toContain("finish_close"); // the quit waits for the read
  await release(page, "read_dropped_photo");
  await expect.poll(async () => calls(page), { timeout: 8000 }).toContain("finish_close");
  const images = await newImages(page);
  expect(images.length).toBe(1);
  expect(await storedPhoto(page, images[0].fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
});

// The user's decision of 2026-12-09: a PNG or SVG carrying a drawing, dropped on a drawing that
// already has shapes, asks "Replace this drawing?" (Replace / Add as photo / Cancel). The fixture
// drawing has a box, an arrow and a photo, so every drop below asks.
const replaceDialog = (page: Page) => page.getByRole("alertdialog").filter({ hasText: "Replace this drawing?" });
const liveIds = async (page: Page) =>
  (JSON.parse(await storedContent(page)) as { id: string; isDeleted?: boolean }[]).filter((e) => !e.isDeleted).map((e) => e.id);

for (const theme of ["dark", "light"] as const) {
  test.describe(`a drawing image dropped over shapes (${theme})`, () => {
    test.use({ theme });

    test(`v0_39 asks "Replace this drawing?"; Cancel changes nothing (${theme})`, async ({ page }) => {
      await openDrawing(page);
      await logCalls(page);
      const before = await storedContent(page);
      await dropScenePng(page);
      const dialog = replaceDialog(page);
      await expect(dialog).toBeVisible({ timeout: 5000 });
      await expect(dialog.getByRole("button", { name: "Replace" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Add as photo" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused(); // Enter replaces nothing
      await page.waitForTimeout(300); // the zoom-in finishes
      await expect(page).toHaveScreenshot(`drawing-replace-dialog-${theme}.png`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(1500);
      expect(await storedContent(page)).toBe(before);
      expect(await calls(page)).not.toContain("save_drawing_file");
    });
  });
}

test("v0_39 Replace loads the dropped drawing in place of the shapes", async ({ page }) => {
  await openDrawing(page);
  await dropScenePng(page);
  const dialog = replaceDialog(page);
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => liveIds(page), { timeout: 8000 }).toEqual(["emb-rect"]);
  expect(await newImages(page)).toEqual([]);
});

test("v0_39 Add as photo stores the drawing image and places it; the shapes stay", async ({ page }) => {
  await openDrawing(page);
  await logCalls(page);
  const before = await liveIds(page);
  await dropScenePng(page);
  const dialog = replaceDialog(page);
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Add as photo" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await newImages(page)).length, { timeout: 8000 }).toBe(1);
  const [img] = await newImages(page);
  expect(await storedPhoto(page, img.fileId!)).toContain("data:image/png;base64,iVBORw0KGgo");
  const after = await liveIds(page);
  expect(after).toEqual(expect.arrayContaining(before));
  expect(after).not.toContain("emb-rect");
});

// The same question for a drawing image dropped from Explorer (Tauri's drop event).
test("v0_39 a drawing image dropped from Explorer over shapes asks too; Replace loads it", async ({ page }) => {
  await openDrawing(page);
  await page.evaluate(async (make) => {
    // The same scene PNG `dropScenePng` builds, served by `read_dropped_photo`.
    const w = window as unknown as MockWindow & { __scenePng?: ArrayBuffer };
    const photo = await ((0, eval)(make) as (rgb: string) => Promise<File>)("rgb(240,240,240)");
    const png = new Uint8Array(await photo.arrayBuffer());
    const scene = JSON.stringify({ type: "excalidraw", version: 2, source: "test", elements: [{ id: "emb-rect", type: "rectangle", x: 0, y: 0, width: 160, height: 90, strokeColor: "#1e1e1e", backgroundColor: "transparent" }], appState: {}, files: {} });
    const data = new TextEncoder().encode(`application/vnd.excalidraw+json\0${scene}`);
    const typed = new Uint8Array([...new TextEncoder().encode("tEXt"), ...data]);
    let crc = -1;
    for (const byte of typed) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ -1) >>> 0;
    const chunk = new Uint8Array(12 + data.length);
    const v = new DataView(chunk.buffer);
    v.setUint32(0, data.length);
    chunk.set(typed, 4);
    v.setUint32(8 + data.length, crc);
    const out = new Uint8Array([...png.subarray(0, 33), ...chunk, ...png.subarray(33)]);
    w.__scenePng = out.buffer;
    w.__tesseract_mock.setCommand("read_dropped_photo", () => w.__scenePng!.slice(0));
  }, MAKE_PHOTO);
  await osDrop(page, [String.raw`C:\Pics\drawing.png`], { x: 900, y: 640 });
  const dialog = replaceDialog(page);
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect.poll(async () => liveIds(page), { timeout: 8000 }).toEqual(["emb-rect"]);
});
