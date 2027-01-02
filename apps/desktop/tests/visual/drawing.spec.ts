import { emit, expect, fail, FIXED_NOW, hold, openBoard, pass, sent, shot, test, withMock, type Page } from "./fixtures";
import { closed, expectClosed, requestClose } from "./notes";

/**
 * The Drawing editor, with the real Excalidraw: what it saves and when, the photos put into it, and
 * the reading of its picture. The saver alone is `lib/drawingSave.test.ts`, the size limit and the
 * order store-then-place `lib/drawingPhotos.test.ts`, the polling `lib/drawingReading.test.ts`.
 *
 * The fixture drawing "Sync, drawn" has a box with a word, an arrow and a photo, and a stored reading.
 */

const DRAWING_ID = "obj-draw-sync";
const PHOTO = "C:/Vault/attachments/drawing-desk-photo.svg";

const editor = (page: Page) => page.locator(".excalidraw");
const canvas = (page: Page) => page.locator(".excalidraw__canvas.interactive");
const strip = (page: Page) => page.getByRole("region", { name: "What Tesseract read" });
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const undo = (page: Page) => page.getByRole("button", { name: "Undo" });
/** Excalidraw in view mode: no tool, key or pointer can change the scene. */
const viewMode = (page: Page) => page.locator(".excalidraw.excalidraw--view-mode");
const toast = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });
const question = (page: Page) => page.getByRole("alertdialog");

const fromInbox = (page: Page) => page.locator(`.board-card[data-card-id="${DRAWING_ID}"]`).dblclick();
/** Excalidraw has the scene: shapes of it are painted, not only the background. */
const drawn = (page: Page) =>
  expect
    .poll(() =>
      page.locator(".excalidraw__canvas.static").evaluate((c: HTMLCanvasElement) => {
        const px = new Uint32Array(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.buffer);
        return px.some((p) => p !== px[0]);
      }),
    )
    .toBe(true);

async function openDrawing(page: Page) {
  await openBoard(page);
  // The app draws missing pictures three seconds after it starts. Done now, or it could come in the
  // middle of a test and draw the picture that the test is counting.
  await pass(page, 3000);
  await expect.poll(() => sent(page, "drawings_needing_picture")).toHaveLength(1);
  await fromInbox(page);
  await drawn(page);
}
/** Ctrl+Shift+N: a new, empty drawing. It has no reading, so no strip. */
async function openNewDrawing(page: Page) {
  await focusCanvas(page);
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0);
  await expect(canvas(page)).toBeVisible();
}
/** Excalidraw's keys only work with the focus inside it. */
const focusCanvas = (page: Page) => editor(page).click({ position: { x: 950, y: 430 } });

/** Draw a rectangle in an empty part of the canvas. */
async function drawBox(page: Page) {
  await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true });
  await page.mouse.move(700, 560);
  await page.mouse.down();
  await page.mouse.move(800, 620, { steps: 10 });
  await page.mouse.up();
  await expect(undo(page)).toBeEnabled();
}

interface Element {
  id: string;
  type: string;
  fileId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
}
const content = (page: Page, id = DRAWING_ID) => withMock(page, (mock, id) => mock.stored(id)?.content ?? "[]", id);
/** The shapes the Vault holds for a drawing, without the erased ones. */
const shapes = async (page: Page, id = DRAWING_ID) => (JSON.parse(await content(page, id)) as Element[]).filter((e) => !e.isDeleted);
const boxes = async (page: Page, id = DRAWING_ID) => (await shapes(page, id)).filter((e) => e.type === "rectangle").length;
/** The photos in it, other than the fixture's own. */
const photos = async (page: Page) => (await shapes(page)).filter((e) => e.type === "image" && e.id !== "el-photo");
const ids = async (page: Page) => (await shapes(page)).map((e) => e.id);
/** The newest drawing's id. */
const newestDrawing = (page: Page) =>
  withMock(page, (mock) => (mock.getCommand("list_objects")!({ objectType: "canvas_drawing" }) as { id: string }[])[0].id);

/** Every photo placed in the drawing has its file, with its bytes. */
async function expectStoredPhotos(page: Page, n: number) {
  await expect.poll(async () => (await photos(page)).length).toBe(n);
  const urls = await withMock(
    page,
    (mock, [id, placed]) => {
      const files = mock.getCommand("drawing_files")!({ drawingId: id }) as { fileId: string; filePath: string }[];
      const { convertFileSrc } = (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string } }).__TAURI_INTERNALS__;
      return placed.map((fileId) => convertFileSrc(files.find((f) => f.fileId === fileId)!.filePath));
    },
    [DRAWING_ID, (await photos(page)).map((p) => p.fileId)] as const,
  );
  for (const url of urls) expect(url).toContain("data:image/png;base64,iVBORw0KGgo");
}

/** Two photos dropped 200 px right and 80 px down of each other lie that far apart in the drawing. */
async function expectPlacesApart(page: Page) {
  const centre = (e: Element) => ({ x: e.x + e.width / 2, y: e.y + e.height / 2 });
  const [a, b] = (await photos(page)).map(centre).sort((p, q) => p.x - q.x);
  expect([Math.round(b.x - a.x), Math.round(b.y - a.y)]).toEqual([200, 80]);
}
const LEFT = { x: 700, y: 560 };
const RIGHT = { x: 900, y: 640 };

/** A flat-coloured PNG, one photo per colour. `scene`: with a drawing of one box inside, as Excalidraw exports it. */
const png = (page: Page, rgb: string, opts: { scene?: boolean } = {}) =>
  page.evaluate(
    async ([rgb, scene]) => {
      const c = Object.assign(document.createElement("canvas"), { width: 120, height: 80 });
      const g = c.getContext("2d")!;
      g.fillStyle = rgb;
      g.fillRect(0, 0, 120, 80);
      const plain = new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"))).arrayBuffer());
      if (!scene) return [...plain];
      const box = { id: "emb-rect", type: "rectangle", x: 0, y: 0, width: 160, height: 90, strokeColor: "#1e1e1e", backgroundColor: "transparent" };
      const json = JSON.stringify({ type: "excalidraw", version: 2, source: "test", elements: [box], appState: {}, files: {} });
      // A PNG text chunk after the header: its length, `tEXt`, the key, the scene, and a checksum.
      const body = new TextEncoder().encode(`tEXtapplication/vnd.excalidraw+json\0${json}`);
      let crc = -1;
      for (const byte of body) {
        crc ^= byte;
        for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
      const chunk = new Uint8Array(body.length + 8);
      new DataView(chunk.buffer).setUint32(0, body.length - 4);
      chunk.set(body, 4);
      new DataView(chunk.buffer).setUint32(body.length + 4, (crc ^ -1) >>> 0);
      return [...plain.subarray(0, 33), ...chunk, ...plain.subarray(33)];
    },
    [rgb, opts.scene ?? false] as const,
  );

/** Drop an image on the canvas from another program's window. `thenBack`: and press Back before it has loaded. */
async function drop(page: Page, bytes: number[], at = LEFT, thenBack = false) {
  await page.evaluate(
    ([bytes, at, thenBack]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "photo.png", { type: "image/png" }));
      const target = document.querySelector(".excalidraw__canvas.interactive")!;
      target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
      if (thenBack) [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Back")!.click();
    },
    [bytes, at, thenBack] as const,
  );
}
/** Drop files from Explorer, as Tauri reports it: paths, and a position in physical pixels. */
const dropFromExplorer = (page: Page, paths: string[], at: { x: number; y: number }) =>
  emit(page, "tauri://drag-drop", { paths, position: at });
/** What Rust reads from disk for those paths. Any other path fails. */
const onDisk = (page: Page, files: Record<string, number[]>) =>
  withMock(
    page,
    (mock, files) =>
      mock.setCommand("read_dropped_photo", ({ path }) => {
        if (!files[path as string]) throw new Error("no such file");
        return new Uint8Array(files[path as string]).buffer;
      }),
    files,
  );

// --- What it shows, and its picture -------------------------------------------------------------

test("opening shows the reading and reads only the photos in the scene; leaving a changed drawing draws its picture", async ({ page }) => {
  await openBoard(page);
  await pass(page, 3000);
  await expect.poll(() => sent(page, "drawings_needing_picture")).toHaveLength(1);
  const read = await page.evaluateHandle((id) => {
    const w = window as unknown as {
      __tesseract_mock: { getCommand: (c: string) => (a: unknown) => unknown };
      __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string };
    };
    // A photo whose adding was cut short: stored, and in no scene.
    w.__tesseract_mock.getCommand("save_drawing_file")({ drawingId: id, fileId: "orphan", mimeType: "image/png", bytes: [137, 80, 78, 71] });
    const read: string[] = [];
    const real = w.__TAURI_INTERNALS__.convertFileSrc;
    w.__TAURI_INTERNALS__.convertFileSrc = (p) => (read.push(p), real(p));
    return read;
  }, DRAWING_ID);
  await fromInbox(page);
  await drawn(page);
  // Tidied: the words found and the description, without the model's labels.
  await expect(strip(page).getByRole("list", { name: "Words found" })).toHaveText("sync");
  await expect(strip(page)).toContainText("A box labelled sync with an arrow pointing to a photo of a desk.");
  await expect(strip(page)).not.toContainText(/Words:|Shows:/);
  await expect.poll(async () => (await read.jsonValue()).join()).toContain("drawing-desk-photo");
  expect((await read.jsonValue()).join()).not.toContain("orphan");
  await shot(page, "drawing-reading");

  await drawBox(page);
  await back(page).click();
  await expect.poll(() => sent(page, "save_drawing_picture")).toHaveLength(1);
  expect(await boxes(page)).toBe(2);
  await fromInbox(page);
  await expect(strip(page)).toContainText("Not read yet");
});

test("an open drawing follows its reading without reloading the scene, also one reopened before its picture was saved", async ({ page }) => {
  await openDrawing(page);
  const picture = await hold(page, "save_drawing_picture");
  await drawBox(page);
  await back(page).click();
  await fromInbox(page);
  await expect(strip(page)).toContainText("Not read yet");
  await drawn(page);
  await focusCanvas(page);
  await page.keyboard.press("Control+="); // a reload of the scene would reset the zoom
  const zoom = page.getByRole("button", { name: "Reset zoom" });
  await expect(zoom).not.toHaveText("100%");
  const zoomed = await zoom.innerText();
  await picture.release();
  await expect.poll(async () => (await sent(page, "save_drawing_picture")).length).toBeGreaterThan(0);

  const reading = (r: { reading: string | null; pending: boolean; failed?: boolean }) =>
    withMock(page, (mock, [id, r]) => mock.setDrawingReading(id, r), [DRAWING_ID, r] as const);
  await reading({ reading: null, pending: false, failed: true });
  await expect(strip(page)).toContainText("Couldn't read this drawing");
  const asked = (await sent(page, "get_object")).length;
  await pass(page, 9000); // two polls
  expect(await sent(page, "get_object")).toHaveLength(asked);
  await reading({ reading: null, pending: true }); // "Retry failed"
  await expect(strip(page)).toContainText("Not read yet");
  await reading({ reading: "Words:\nhouse\nShows: A small house.", pending: false });
  await expect(strip(page)).toContainText("A small house.");
  await expect(zoom).toHaveText(zoomed);
});

test("no picture is saved with a photo missing from it; once the photo loads, one is", async ({ page }) => {
  /** Every `n`th loading of the photo from now on fails; 0 mends it. */
  const failLoad = (n: number) => page.evaluate((n) => Object.assign(window, { __failLoad: n, __loads: 0 }), n);
  await page.addInitScript(() => {
    const w = window as unknown as { __failLoad?: number; __loads?: number };
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...src,
      set(this: HTMLImageElement, url: string) {
        const fails = w.__failLoad && url.startsWith("data:image/svg+xml;base64,") && (w.__loads = (w.__loads ?? 0) + 1) === w.__failLoad;
        src.set!.call(this, fails ? "data:image/png;base64,AAAA" : url);
      },
    });
  });
  const reopen = async () => {
    await fromInbox(page);
    await drawn(page);
  };
  const leave = async () => {
    const asked = (await sent(page, "drawing_picture_source")).length;
    await back(page).click();
    await expect.poll(async () => (await sent(page, "drawing_picture_source")).length).toBeGreaterThan(asked);
  };
  const svg = (body: string) => `data:image/svg+xml;base64,${Buffer.from(body).toString("base64")}`;
  const photoFile = (url: string) => withMock(page, (mock, [path, url]) => mock.writeFile(path, url), [PHOTO, url] as const);

  await openDrawing(page);
  await test.step("its bytes are damaged", async () => {
    await photoFile(svg("truncated garbage"));
    await drawBox(page);
    await leave();
    await pass(page, 1000);
    expect(await sent(page, "save_drawing_picture")).toEqual([]);
  });
  await test.step("it loads for the check before the export, and then not inside it", async () => {
    await photoFile(svg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="gray"/></svg>'));
    await reopen();
    await failLoad(2);
    await leave();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __loads: number }).__loads)).toBeGreaterThanOrEqual(2);
    await pass(page, 1000);
    expect(await sent(page, "save_drawing_picture")).toEqual([]);
  });
  await test.step("it loads", async () => {
    await failLoad(0);
    await reopen();
    await leave();
    await expect.poll(() => sent(page, "save_drawing_picture")).toHaveLength(1);
  });
});

// --- Saving, leaving, quitting ---------------------------------------------------------------------

test("a stroke drawn just before a quit is saved before it finishes", async ({ page }) => {
  await openDrawing(page);
  const save = await hold(page, "update_object");
  await drawBox(page);
  await requestClose(page, "quit"); // inside the autosave's wait
  await save.reached();
  await pass(page, 500);
  expect(await closed(page)).toEqual([]);
  await save.release();
  await expectClosed(page, ["quit:1"]);
  expect(await boxes(page)).toBe(2);
});

test("a drawing that won't save stops the quit, frozen while it asks; Don't quit gives it back as it was", async ({ page }) => {
  await openDrawing(page);
  await fail(page, "update_object");
  await drawBox(page);
  await expect(viewMode(page)).toHaveCount(0);
  await requestClose(page, "quit");
  await expect(question(page)).toContainText('the drawing "Sync, drawn" wasn\'t saved (disk full)');
  await expect(question(page).getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(question(page).getByRole("button", { name: "Quit without saving" })).toBeVisible();
  await expect(viewMode(page)).toHaveCount(1);
  await question(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(viewMode(page)).toHaveCount(0);

  // The view mode the person had chosen (Alt+R) comes back too, and is still theirs to end.
  await focusCanvas(page);
  await page.keyboard.press("Alt+r");
  await expect(viewMode(page)).toHaveCount(1);
  await requestClose(page, "quit");
  await question(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(viewMode(page)).toHaveCount(1);
  await focusCanvas(page);
  await page.keyboard.press("Alt+r");
  await expect(viewMode(page)).toHaveCount(0);
});

test("Back with a save that fails keeps the drawing open; once it saves, Back leaves", async ({ page }) => {
  await openDrawing(page);
  const disk = await fail(page, "update_object");
  await drawBox(page);
  await back(page).click();
  await expect(toast(page, "It stays open until it saves")).toBeVisible();
  await expect(editor(page)).toBeVisible();
  await disk.heal();
  await back(page).click();
  await expect(page.locator(".board-card").first()).toBeVisible();
  expect(await boxes(page)).toBe(2);
});

test("leaving anyway keeps the unsaved drawing: the quit asks, and Try again stores it", async ({ page }) => {
  await openDrawing(page);
  const disk = await fail(page, "update_object");
  await drawBox(page);
  await back(page).click();
  await page.getByRole("button", { name: "Leave anyway" }).click();
  await expect(page.locator(".board-card").first()).toBeVisible();
  await requestClose(page, "quit");
  await expect(question(page)).toContainText('the drawing "Sync, drawn" wasn\'t saved');
  await disk.heal();
  await question(page).getByRole("button", { name: "Try again" }).click();
  await expectClosed(page, ["quit:1"]);
  expect(await boxes(page)).toBe(2);
});

test("a new drawing opened from a drawing, and Back: each keeps its own scene", async ({ page }) => {
  await openDrawing(page);
  const before = await ids(page);
  await openNewDrawing(page);
  const other = await newestDrawing(page);
  expect(other).not.toBe(DRAWING_ID);
  await drawBox(page);
  await back(page).click();
  await expect(strip(page)).toBeVisible();
  expect(await boxes(page, other)).toBe(1);
  expect(await content(page, other)).not.toContain("el-word");
  expect((await ids(page)).sort()).toEqual(before.sort());
});

test("Back still saving when another drawing opens: that one isn't closed by it, and the picture is drawn once", async ({ page }) => {
  await openDrawing(page);
  const save = await hold(page, "update_object", { id: DRAWING_ID });
  await drawBox(page);
  await back(page).click();
  await expect(page.getByText("Saving…")).toBeVisible();
  await page.keyboard.press("Control+Shift+N");
  await expect(strip(page)).toHaveCount(0);
  await expect(canvas(page)).toBeVisible();
  await save.release();
  await expect.poll(() => sent(page, "save_drawing_picture")).toHaveLength(1);
  await pass(page, 2500);
  await expect(editor(page)).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  await expect(toast(page, "It stays open until it saves")).toHaveCount(0);
  expect(await boxes(page)).toBe(2);
  expect((await sent(page, "drawing_picture_source")).filter((a) => a.id === DRAWING_ID)).toHaveLength(1);
});

test("reopened while its last save hangs, a drawing says so and can be left; the save still lands", async ({ page }) => {
  await openDrawing(page);
  const save = await hold(page, "update_object", { id: DRAWING_ID });
  await drawBox(page);
  await openNewDrawing(page); // the first is handed over with its save held
  await save.reached();
  await back(page).click();
  const waiting = page.getByRole("status").filter({ hasText: "Still saving this drawing" });
  await expect(waiting).toBeVisible();
  await pass(page, 8000);
  await expect(waiting).toContainText("you can go back");
  await back(page).click();
  await expect(page.locator(".board-card").first()).toBeVisible();
  await save.release();
  await expect.poll(() => boxes(page)).toBe(2);
  await fromInbox(page);
  await expect(strip(page)).toBeVisible();
});

test("leaving the moment it opens never writes an emptied scene", async ({ page }) => {
  await openBoard(page);
  await fromInbox(page);
  await editor(page).waitFor();
  await page.keyboard.press("Control+Shift+N"); // before Excalidraw has the scene
  await expect(strip(page)).toHaveCount(0);
  await pass(page, 1500);
  for (const { id, patch } of (await sent(page, "update_object")) as { id: string; patch: { content?: string } }[])
    if (id === DRAWING_ID && patch.content !== undefined) expect(patch.content).toContain("el-box");
  expect(await ids(page)).toEqual(expect.arrayContaining(["el-box", "el-word", "el-arrow", "el-photo"]));
});

// --- Photos --------------------------------------------------------------------------------------------

test("two photos dropped, then Back at once: both files and places survive reopening", async ({ page }) => {
  await openDrawing(page);
  await drop(page, await png(page, "rgb(200,60,60)"), LEFT);
  await drop(page, await png(page, "rgb(60,160,90)"), RIGHT);
  await back(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expectStoredPhotos(page, 2);
  await expectPlacesApart(page);
  const placed = await photos(page);
  expect(placed[0].fileId).not.toBe(placed[1].fileId);
  await fromInbox(page);
  await drawn(page);
  await pass(page, 1000);
  expect(await photos(page)).toEqual(placed);
});

test("a photo is added by pasting over the canvas and with Add photo, and not when it can't be stored", async ({ page }) => {
  await openDrawing(page);
  await expect(page.locator('[data-testid="toolbar-image"]')).toHaveCount(0); // Excalidraw's own tool
  const before = await ids(page);

  const disk = await fail(page, "save_drawing_file");
  await drop(page, await png(page, "rgb(120,160,200)"));
  await expect(toast(page, "Couldn't add photo")).toBeVisible();
  await disk.heal();
  await pass(page, 1000);
  expect(await ids(page)).toEqual(before);

  const paste = async (rgb: string) => {
    const bytes = await png(page, rgb);
    await page.evaluate((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "photo.png", { type: "image/png" }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, bytes);
  };
  const tried = (await sent(page, "save_drawing_file")).length;
  await back(page).hover(); // over the header, not the canvas
  await paste("rgb(10,20,30)");
  await pass(page, 1000);
  expect(await sent(page, "save_drawing_file")).toHaveLength(tried);
  await page.mouse.move(760, 600);
  await paste("rgb(30,20,10)");
  await expectStoredPhotos(page, 1);

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add photo" }).click();
  await (await chooser).setFiles({ name: "chosen.png", mimeType: "image/png", buffer: Buffer.from(await png(page, "rgb(90,90,200)")) });
  await expectStoredPhotos(page, 2);
});

test("a photo dropped from Explorer is stored and placed; other files are named; the Inbox behind imports nothing", async ({ page }) => {
  const [cat, notes] = [String.raw`C:\Pics\cat.png`, String.raw`C:\Docs\notes.pdf`];
  await openDrawing(page);
  await onDisk(page, { [cat]: await png(page, "rgb(60,90,200)") });
  await drop(page, await png(page, "rgb(200,60,60)"), LEFT); // for the position
  await dropFromExplorer(page, [cat, notes], RIGHT);
  await expect(toast(page, "Not added: notes.pdf")).toBeVisible();
  await expectStoredPhotos(page, 2);
  await expectPlacesApart(page);
  expect(await sent(page, "read_dropped_photo")).toEqual([{ path: cat }]);
  expect(await sent(page, "import_files_to_vault")).toEqual([]);
  // Back on the Inbox the same drop is the Canvas's again.
  await back(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator(".board-card").first()).toBeVisible();
  await expect(async () => {
    await dropFromExplorer(page, [cat], { x: 600, y: 400 });
    expect(await sent(page, "import_files_to_vault")).not.toEqual([]);
  }).toPass();
});

test("a quit while a photo from Explorer is still being read waits for it, and keeps it", async ({ page }) => {
  const path = String.raw`C:\Pics\held.png`;
  await openDrawing(page);
  await onDisk(page, { [path]: await png(page, "rgb(30,160,90)") });
  const read = await hold(page, "read_dropped_photo");
  await dropFromExplorer(page, [path], RIGHT);
  await read.reached();
  await requestClose(page, "quit");
  await pass(page, 1500);
  expect(await closed(page)).toEqual([]);
  expect(await photos(page)).toEqual([]); // not in the drawing before it is stored
  await read.release();
  await expectClosed(page, ["quit:1"]);
  await expectStoredPhotos(page, 1);
});

test("a photo dropped while Back is saving is not taken", async ({ page }) => {
  await openDrawing(page);
  await drawBox(page);
  const save = await hold(page, "update_object");
  await back(page).click();
  await save.reached();
  await drop(page, await png(page, "rgb(120,160,200)"));
  await pass(page, 1000);
  await save.release();
  await expect(editor(page)).toHaveCount(0);
  await pass(page, 1000);
  expect(await sent(page, "save_drawing_file")).toEqual([]);
  expect(await photos(page)).toEqual([]);
});

// --- An image that carries a drawing -------------------------------------------------------------------

test("a PNG carrying a drawing, dropped on an empty one, then Back at once: it is saved as shapes, not as a photo", async ({ page }) => {
  await openDrawing(page);
  await openNewDrawing(page);
  const other = await newestDrawing(page);
  await pass(page, 1000);
  await drop(page, await png(page, "rgb(240,240,240)", { scene: true }), LEFT, true);
  await expect(strip(page)).toBeVisible(); // the first drawing again
  expect((await shapes(page, other)).map((e) => e.type)).toEqual(["rectangle"]);
  expect(await sent(page, "save_drawing_file")).toEqual([]);
});

test("a PNG carrying a drawing, dropped over shapes, asks: Cancel, Add as photo or Replace", async ({ page }) => {
  await openDrawing(page);
  const before = await ids(page);
  const image = await png(page, "rgb(240,240,240)", { scene: true });
  let now = FIXED_NOW.getTime();
  const ask = question(page).filter({ hasText: "Replace this drawing?" });
  const answer = async (name: string) => {
    await ask.getByRole("button", { name }).click();
    await expect(ask).toHaveCount(0);
    // The same files again within a second are one drop, reported by both the page and Tauri.
    await page.clock.setFixedTime((now += 2000));
  };
  await test.step("Cancel has the focus, and changes nothing", async () => {
    await drop(page, image);
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    await shot(page, "drawing-replace-question");
    await answer("Cancel");
    await pass(page, 1500);
    expect(await ids(page)).toEqual(before);
    expect(await sent(page, "save_drawing_file")).toEqual([]);
  });
  await test.step("Add as photo places the image beside the shapes", async () => {
    await drop(page, image);
    await answer("Add as photo");
    await expectStoredPhotos(page, 1);
    expect(await ids(page)).toEqual(expect.arrayContaining(before));
    expect(await ids(page)).not.toContain("emb-rect");
  });
  await test.step("Replace puts the dropped drawing in place of everything, from Explorer too", async () => {
    const path = String.raw`C:\Pics\drawing.png`;
    await onDisk(page, { [path]: image });
    await dropFromExplorer(page, [path], RIGHT);
    await answer("Replace");
    await expect.poll(() => ids(page)).toEqual(["emb-rect"]);
  });
});
