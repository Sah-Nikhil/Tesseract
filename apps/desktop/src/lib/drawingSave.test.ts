import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { registerCloseFlush, releaseCloseLocks, runQuitFlushes } from "./closeFlush";
import { bytesToDataUrl, dataUrlToBytes, referencedFileIds, type DrawingFilesMap } from "./drawingFiles";
import { DrawingSaver, drawingCloseFlusher, type DrawingSaveDeps } from "./drawingSave";
import { forgetNoteWritesForTests } from "./noteWrites";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => forgetNoteWritesForTests());

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 255, 1, 2, 3]);
const photo = (id: string, bytes = PNG): DrawingFilesMap => ({
  [id]: { id, mimeType: "image/png", dataURL: bytesToDataUrl(bytes, "image/png"), created: 1 },
});
const stroke = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "freedraw", x: 0, y: 0, ...extra });
const image = (id: string, fileId: string, extra: Record<string, unknown> = {}) => ({ id, type: "image", fileId, ...extra });

/** A saver whose saves are logged and controllable. */
function harness(over: Partial<DrawingSaveDeps> = {}, stored: string[] = []) {
  const contents: string[] = [];
  const files: { fileId: string; mimeType: string; bytes: number[] }[] = [];
  const deps: DrawingSaveDeps = {
    saveContent: (c) => (contents.push(c), Promise.resolve()),
    saveFile: (fileId, mimeType, bytes) => (files.push({ fileId, mimeType, bytes }), Promise.resolve()),
    delayMs: 600,
    ...over,
  };
  return { saver: new DrawingSaver(deps, stored), contents, files };
}

describe("v0_39 the drawing editor's saves", () => {
  test("v0_39 photos are found in live and erased image elements", () => {
    expect(
      referencedFileIds([stroke("s"), image("i1", "f1"), image("i2", "f2", { isDeleted: true }), image("i3", "f1")]).sort(),
    ).toEqual(["f1", "f2"]);
    expect(dataUrlToBytes(bytesToDataUrl(PNG, "image/png"))).toEqual({ mimeType: "image/png", bytes: PNG });
  });

  test("v0_39 a photo is sent at once, not on the 600 ms timer, and only once", async () => {
    const h = harness();
    h.saver.change([image("i1", "f1")], photo("f1"));
    await tick();
    expect(h.files.map((f) => f.fileId)).toEqual(["f1"]);
    expect(h.files[0].bytes).toEqual(Array.from(PNG));
    expect(h.contents).toEqual([]); // the scene waits for its timer
    h.saver.change([image("i1", "f1"), stroke("s")], photo("f1"));
    await h.saver.flush();
    expect(h.files.length).toBe(1);
    expect(h.contents.length).toBe(1);
    h.saver.dispose();
  });

  test("v0_39 a photo loaded with the drawing is never sent again; an erased one's file is kept", async () => {
    const h = harness({}, ["f1"]);
    h.saver.change([image("i1", "f1", { isDeleted: true })], photo("f1"));
    await h.saver.flush();
    expect(h.files).toEqual([]);
    h.saver.dispose();
  });

  test("v0_39 the close flusher waits for a slow save", async () => {
    let land: () => void = () => {};
    const h = harness({ saveContent: () => new Promise<void>((r) => (land = r)) });
    const un = registerCloseFlush(drawingCloseFlusher(() => h.saver, () => "Cell"));
    h.saver.change([stroke("s")], {});
    let settled = false;
    const quitting = runQuitFlushes("quit", 2000).then((r) => ((settled = true), r));
    await tick(40);
    expect(settled).toBe(false);
    land();
    expect(await quitting).toEqual({ outcome: "saved", reasons: [] });
    releaseCloseLocks();
    un();
    h.saver.dispose();
  });

  test("v0_39 the close flusher waits for a photo still sending", async () => {
    let land: () => void = () => {};
    const h = harness({ saveFile: () => new Promise<void>((r) => (land = r)) });
    const un = registerCloseFlush(drawingCloseFlusher(() => h.saver, () => "Cell"));
    h.saver.change([image("i1", "f1")], photo("f1"));
    let settled = false;
    const quitting = runQuitFlushes("quit", 2000).then((r) => ((settled = true), r));
    await tick(40);
    expect(settled).toBe(false);
    land();
    expect((await quitting).outcome).toBe("saved");
    releaseCloseLocks();
    un();
    h.saver.dispose();
  });

  test("v0_39 the close flusher rejects on a failed save, naming the drawing; Try again re-sends it", async () => {
    let fail = true;
    const h = harness({
      saveContent: (c) => (fail ? Promise.reject(new Error("disk full")) : (h.contents.push(c), Promise.resolve())),
    });
    const un = registerCloseFlush(drawingCloseFlusher(() => h.saver, () => "Cell"));
    h.saver.change([stroke("s")], {});
    const first = await runQuitFlushes("quit", 2000);
    expect(first.outcome).toBe("failed");
    expect(first.reasons[0]).toBe('the drawing "Cell" wasn\'t saved (disk full)');
    expect(h.saver.hasUnsaved()).toBe(true);
    fail = false;
    expect(await runQuitFlushes("quit", 2000)).toEqual({ outcome: "saved", reasons: [] });
    expect(h.contents).toEqual([JSON.stringify([stroke("s")])]);
    expect(h.saver.hasUnsaved()).toBe(false);
    releaseCloseLocks();
    un();
    h.saver.dispose();
  });

  test("v0_39 a failed photo fails the flush, and is sent again by the next one", async () => {
    let fail = true;
    const sent: string[] = [];
    const h = harness({
      saveFile: (fileId) => (fail ? Promise.reject(new Error("no space")) : (sent.push(fileId), Promise.resolve())),
    });
    h.saver.change([image("i1", "f1")], photo("f1"));
    let err: unknown = null;
    await h.saver.flush().catch((e: unknown) => (err = e));
    expect(String(err)).toContain("a photo: no space");
    fail = false;
    await h.saver.flush();
    expect(sent).toEqual(["f1"]);
    h.saver.dispose();
  });

  test("v0_39 an older failed scene isn't re-armed over a newer one", async () => {
    let calls = 0;
    let releaseFirst: (ok: boolean) => void = () => {};
    const h = harness({
      saveContent: (c) => {
        calls += 1;
        if (calls === 1) return new Promise<void>((res, rej) => (releaseFirst = (ok) => (ok ? res() : rej(new Error("busy")))));
        h.contents.push(c);
        return Promise.resolve();
      },
    });
    h.saver.change([stroke("old")], {});
    const firstFlush = h.saver.flush().catch(() => undefined);
    await tick();
    h.saver.change([stroke("old"), stroke("new")], {}); // drawn while the first save is out
    const secondFlush = h.saver.flush();
    releaseFirst(false);
    await firstFlush;
    await secondFlush;
    await h.saver.flush();
    expect(h.contents).toEqual([JSON.stringify([stroke("old"), stroke("new")])]);
    h.saver.dispose();
  });
});

// The same saves through the browser mock of the Tauri commands (`src/mock/tauri.ts`): a photo
// dropped in, saved, and the drawing opened again still has it.
describe("v0_39 a drawing's photo survives saving and reopening (through the mock)", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadWindow = "window" in g;
  beforeAll(async () => {
    if (!hadWindow) g.window = g;
    const { installTauriMock } = await import("../mock/tauri");
    installTauriMock();
  });
  afterAll(() => {
    delete g.__TAURI_INTERNALS__;
    delete g.__TAURI_EVENT_PLUGIN_INTERNALS__;
    delete g.__tesseract_mock;
    if (!hadWindow) delete g.window;
  });

  test("v0_39 files round trip: save_drawing_file, then drawing_files and the file itself", async () => {
    const api = await import("./api");
    const { loadDrawingFiles } = await import("./drawingFiles");
    const id = "obj-draw-sync";
    const before = await loadDrawingFiles(id);
    const saver = new DrawingSaver(
      {
        saveContent: (content) => api.updateObject(id, { content }),
        saveFile: (fileId, mimeType, bytes) => api.saveDrawingFile(id, fileId, mimeType, bytes),
      },
      Object.keys(before),
    );
    const scene = [stroke("s"), image("i-new", "file-new-photo")];
    saver.change(scene, { ...before, ...photo("file-new-photo") });
    await saver.flush();
    saver.dispose();

    // Reopen: the scene and the photo come back as they went in.
    const o = await api.getDrawing(id);
    expect(JSON.parse(o.content ?? "[]")).toEqual(scene);
    const after = await loadDrawingFiles(id);
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), "file-new-photo"].sort());
    expect(after["file-new-photo"].mimeType).toBe("image/png");
    expect(dataUrlToBytes(after["file-new-photo"].dataURL).bytes).toEqual(PNG);
  });

  // Review P3-3: makes its own change, so it passes alone too.
  test("v0_39 the mock's picture commands: a changed drawing needs a picture, a stale one is refused", async () => {
    const api = await import("./api");
    const id = "obj-draw-sync";
    await api.updateObject(id, { content: JSON.stringify([stroke("own-change", { version: 1 })]) });
    const src = await api.drawingPictureSource(id);
    expect(src).not.toBeNull();
    expect(JSON.parse(src!.content)).toEqual([stroke("own-change", { version: 1 })]);
    expect((await api.drawingsNeedingPicture()).map((d) => d.id)).toContain(id);
    expect(await api.saveDrawingPicture(id, "not-the-fingerprint", [1, 2, 3])).toBe(false);
    expect(await api.saveDrawingPicture(id, src!.fingerprint, [1, 2, 3])).toBe(true);
    expect(await api.drawingPictureSource(id)).toBeNull();
    const o = await api.getDrawing(id);
    expect(o.drawingReading).toBeNull();
    expect(o.drawingReadingPending).toBe(true);
  });

  // Review P2-6: the render's photo load fails on a stored live photo it can't read; the editor's
  // load leaves it out instead (Excalidraw's placeholder). A photo with no stored row is no error.
  test("v0_39 a picture's photos must all be read; the editor's load tolerates a bad one", async () => {
    const { loadDrawingFiles } = await import("./drawingFiles");
    const id = "obj-draw-sync";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error("asset busy"))) as unknown as typeof fetch;
    try {
      expect(await loadDrawingFiles(id, { only: ["file-desk-photo"] })).toEqual({});
      let err: unknown = null;
      await loadDrawingFiles(id, { only: ["file-desk-photo"], required: ["file-desk-photo"] }).catch((e: unknown) => (err = e));
      expect(String(err)).toContain("couldn't read photo file-desk-photo");
      // Never stored (no row): nothing to read, no failure.
      expect(await loadDrawingFiles(id, { only: ["never-saved"], required: ["never-saved"] })).toEqual({});
    } finally {
      globalThis.fetch = realFetch;
    }
    const ok = await loadDrawingFiles(id, { only: ["file-desk-photo"], required: ["file-desk-photo"] });
    expect(Object.keys(ok)).toEqual(["file-desk-photo"]);
  });

  // Review P2-10: thumbnails read only the live photos, and the cache keeps a bounded number of
  // drawings, dropping the least recently used.
  test("v0_39 thumbnail photos: live ones only, and a bounded cache", async () => {
    const api = await import("./api");
    const { drawingFilesForThumb, thumbCacheKeys, THUMB_CACHE_LIMIT, liveFileIds } = await import("./drawingFiles");
    const scene = [image("live", "file-desk-photo"), image("gone", "file-erased", { isDeleted: true })];
    expect(liveFileIds(scene)).toEqual(["file-desk-photo"]);
    await api.saveDrawingFile("obj-draw-sync", "file-erased", "image/png", Array.from(PNG));
    const got = await drawingFilesForThumb("obj-draw-sync", liveFileIds(scene));
    expect(Object.keys(got)).toEqual(["file-desk-photo"]);
    for (let i = 0; i < THUMB_CACHE_LIMIT + 5; i++) await drawingFilesForThumb(`obj-other-${i}`, []);
    const keys = thumbCacheKeys();
    expect(keys.length).toBe(THUMB_CACHE_LIMIT);
    expect(keys).not.toContain("obj-draw-sync");
    expect(keys[keys.length - 1]).toBe(`obj-other-${THUMB_CACHE_LIMIT + 4}`);
  });
  // Fix round 2 (review R9): a 200 answer whose bytes don't decode fails the render; the same
  // file id with good bytes then passes. (The real decode runs in Chromium: drawing.spec.ts.)
  test("v0_39 a photo that downloads but doesn't decode fails the render; good bytes then pass", async () => {
    const { loadDrawingFiles, requireDecodable } = await import("./drawingFiles");
    const w = globalThis as unknown as { __tesseract_mock: { writeFile: (p: string, d: string) => void } };
    const path = "C:/Vault/attachments/drawing-desk-photo.svg";
    const decode = (url: string) => {
      const text = new TextDecoder().decode(dataUrlToBytes(url).bytes);
      return text.startsWith("<svg") ? Promise.resolve() : Promise.reject(new Error("not an image"));
    };
    const live = ["file-desk-photo"];
    w.__tesseract_mock.writeFile(path, `data:image/svg+xml;base64,${btoa("truncated garbage")}`);
    const bad = await loadDrawingFiles("obj-draw-sync", { only: live, required: live });
    expect(Object.keys(bad)).toEqual(live); // the download itself succeeded
    let err: unknown = null;
    await requireDecodable(bad, live, decode).catch((e: unknown) => (err = e));
    expect(String(err)).toContain("couldn't decode photo file-desk-photo");
    w.__tesseract_mock.writeFile(path, `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')}`);
    const good = await loadDrawingFiles("obj-draw-sync", { only: live, required: live });
    await requireDecodable(good, live, decode);
    // A photo with no stored file isn't checked (it renders as Excalidraw's placeholder).
    await requireDecodable(good, ["never-saved"], () => Promise.reject(new Error("must not be called")));
  });
});

// Fix round 1 (review P1-2): a flush drains to a stable revision.
describe("v0_39 a flush waits for every change, including one made while it saved", () => {
  test("v0_39 a change delivered during the first save is saved by the same flush", async () => {
    let land: () => void = () => {};
    let first = true;
    const h = harness({
      saveContent: (c) => {
        h.contents.push(c);
        if (!first) return Promise.resolve();
        first = false;
        return new Promise<void>((r) => (land = r));
      },
    });
    h.saver.change([stroke("a", { version: 1 })], {});
    let done = false;
    const flushing = h.saver.flush().then(() => (done = true));
    await tick();
    h.saver.change([stroke("a", { version: 2 })], {}); // e.g. Delete pressed while the save is out
    land();
    await tick();
    await flushing;
    expect(done).toBe(true);
    expect(h.contents).toEqual([JSON.stringify([stroke("a", { version: 1 })]), JSON.stringify([stroke("a", { version: 2 })])]);
    expect(h.saver.hasUnsaved()).toBe(false);
    h.saver.dispose();
  });

  test("v0_39 a pan or selection (same scene) is not a change", async () => {
    const h = harness();
    const s1 = [stroke("a", { version: 3, versionNonce: 7 })];
    h.saver.change(s1, {});
    await h.saver.flush();
    const rev = h.saver.revision();
    h.saver.change([stroke("a", { version: 3, versionNonce: 7 })], {});
    expect(h.saver.revision()).toBe(rev);
    expect(h.saver.hasUnsaved()).toBe(false);
    h.saver.dispose();
  });
});

// Fix round 1 (review P1-1): a left editor's saves are owned until stored.
describe("v0_39 a left drawing's saves are kept until stored", () => {
  test("v0_39 a rejected photo after leaving is retried by a quit, which asks until it stores", async () => {
    const { adoptDrawingSaver, drawingOwnerCount, isDrawingHeld } = await import("./drawingOwners");
    let fail = true;
    const sent: string[] = [];
    let pictures = 0;
    const h = harness({
      saveFile: (fileId) => (fail ? Promise.reject(new Error("no space")) : (sent.push(fileId), Promise.resolve())),
    });
    h.saver.change([image("i1", "f-left")], photo("f-left"));
    await tick();
    adoptDrawingSaver("d-left", h.saver, () => "Cell", () => void pictures++);
    await tick(20);
    expect(isDrawingHeld("d-left")).toBe(true);
    // The quit doesn't count the rejected write as done: it asks.
    const q1 = await runQuitFlushes("quit", 2000);
    expect(q1.outcome).toBe("failed");
    expect(q1.reasons[0]).toContain('the drawing "Cell" wasn\'t saved');
    releaseCloseLocks();
    // Try again, now with room: stored, the owner lets go, the picture is drawn.
    fail = false;
    expect((await runQuitFlushes("quit", 2000)).outcome).toBe("saved");
    releaseCloseLocks();
    expect(sent).toEqual(["f-left"]);
    expect(isDrawingHeld("d-left")).toBe(false);
    expect(drawingOwnerCount()).toBe(0);
    expect(pictures).toBe(1);
  });

  test("v0_39 reopening waits for the left editor's queued scenes, newest last", async () => {
    const { adoptDrawingSaver, settleDrawingOwners, isDrawingHeld } = await import("./drawingOwners");
    const stored: string[] = [];
    const gates: (() => void)[] = [];
    const h = harness({
      saveContent: (c) => new Promise<void>((r) => gates.push(() => (stored.push(c), r()))),
    });
    h.saver.change([stroke("v1", { version: 1 })], {});
    const firstFlush = h.saver.flush(); // revision 1 out
    await tick();
    h.saver.change([stroke("v1", { version: 2 })], {}); // revision 2 queued behind it
    adoptDrawingSaver("d-reopen", h.saver, () => "Cell", () => undefined);
    let opened = false;
    const reopen = settleDrawingOwners("d-reopen").then(() => (opened = true));
    await tick(20);
    expect(opened).toBe(false);
    expect(isDrawingHeld("d-reopen")).toBe(true);
    gates.shift()!();
    await tick(20);
    expect(opened).toBe(false); // revision 2 still out
    gates.shift()!();
    await reopen;
    await firstFlush.catch(() => undefined);
    expect(opened).toBe(true);
    expect(stored).toEqual([JSON.stringify([stroke("v1", { version: 1 })]), JSON.stringify([stroke("v1", { version: 2 })])]);
  });
});

// Fix round 2 (review R1): a photo Excalidraw is still adding holds Back and the quit.
describe("v0_39 the live scene", () => {
  test("v0_39 a torn-down editor's empty scene is never saved over the drawing", async () => {
    const scene = { elements: [stroke("s", { version: 1, versionNonce: 1 })] as Record<string, unknown>[], files: {} as DrawingFilesMap };
    const h = harness({ live: () => scene });
    h.saver.change(scene.elements, scene.files);
    scene.elements = []; // Excalidraw empties its scene when it unmounts
    await h.saver.flush();
    expect(h.contents.map((c) => JSON.parse(c) as unknown[])).toEqual([[stroke("s", { version: 1, versionNonce: 1 })]]);
    h.saver.dispose();
  });
});

// Fix round 2 (review R2): a failed photo after the scene is replaced.
describe("v0_39 a failed photo and a replaced scene", () => {
  test("v0_39 a scene import retires a failed photo no element refers to; the new scene saves", async () => {
    let fail = true;
    const sent: string[] = [];
    const h = harness({
      saveFile: (fileId) => (fail ? Promise.reject(new Error("no space")) : (sent.push(fileId), Promise.resolve())),
    });
    h.saver.change([image("i1", "f-old")], photo("f-old"));
    await h.saver.flush().catch(() => undefined);
    expect(h.saver.hasUnsaved()).toBe(true);
    // A drawing file dropped on the editor replaces the scene and its files (`replaceFiles`).
    fail = false;
    h.saver.change([stroke("imported", { version: 1 })], {});
    await h.saver.flush();
    expect(h.saver.hasUnsaved()).toBe(false);
    expect(sent).toEqual([]);
    expect(JSON.parse(h.contents[h.contents.length - 1])).toEqual([stroke("imported", { version: 1 })]);
    h.saver.dispose();
  });

  test("v0_39 a failed photo still in the scene is retried from its kept bytes after the files are replaced", async () => {
    let fail = true;
    const sent: { fileId: string; bytes: number[] }[] = [];
    const h = harness({
      saveFile: (fileId, _m, bytes) => (fail ? Promise.reject(new Error("no space")) : (sent.push({ fileId, bytes }), Promise.resolve())),
    });
    h.saver.change([image("i1", "f-kept")], photo("f-kept"));
    await h.saver.flush().catch(() => undefined);
    fail = false;
    // The element is still there (erased: Undo could bring it back), but Excalidraw's files no
    // longer hold its pixels.
    h.saver.change([image("i1", "f-kept", { isDeleted: true }), stroke("s")], {});
    await h.saver.flush();
    expect(sent).toEqual([{ fileId: "f-kept", bytes: Array.from(PNG) }]);
    h.saver.dispose();
  });

  test("v0_39 a left editor with a superseded failed photo doesn't block reopening once the new scene saves", async () => {
    const { adoptDrawingSaver, settleDrawingOwners, isDrawingHeld } = await import("./drawingOwners");
    const h = harness({ saveFile: () => Promise.reject(new Error("no space")) });
    h.saver.change([image("i1", "f-gone")], photo("f-gone"));
    await h.saver.flush().catch(() => undefined);
    h.saver.change([stroke("imported", { version: 1 })], {});
    adoptDrawingSaver("d-r2", h.saver, () => "Cell", () => undefined);
    await settleDrawingOwners("d-r2");
    expect(isDrawingHeld("d-r2")).toBe(false);
  });
});

// Fix round 3 (review r2 F1): the saver starts from the stored scene.
describe("v0_39 a drawing that wasn't changed is never written", () => {
  const saved = [stroke("kept", { version: 4, versionNonce: 9 }), { id: "box", type: "rectangle", version: 2, versionNonce: 3 }];

  test("v0_39 a flush before the editor's first change writes nothing (no live scene)", async () => {
    const contents: string[] = [];
    const saver = new DrawingSaver(
      { saveContent: (c) => (contents.push(c), Promise.resolve()), saveFile: () => Promise.resolve(), live: () => null },
      [],
      saved,
    );
    await saver.flush();
    expect(contents).toEqual([]);
    expect(saver.hasUnsaved()).toBe(false);
  });

  test("v0_39 a live scene read before the editor is ready is ignored, even an empty one", async () => {
    const contents: string[] = [];
    const saver = new DrawingSaver(
      {
        saveContent: (c) => (contents.push(c), Promise.resolve()),
        saveFile: () => Promise.resolve(),
        live: () => ({ elements: [], files: {} }), // Excalidraw before it has loaded the scene
      },
      [],
      saved,
    );
    await saver.flush();
    expect(contents).toEqual([]);
  });

  test("v0_39 a left editor that never changed anything writes nothing", async () => {
    const { adoptDrawingSaver, settleDrawingOwners } = await import("./drawingOwners");
    const contents: string[] = [];
    const saver = new DrawingSaver(
      { saveContent: (c) => (contents.push(c), Promise.resolve()), saveFile: () => Promise.resolve(), live: () => ({ elements: [], files: {} }) },
      [],
      saved,
    );
    adoptDrawingSaver("d-f1", saver, () => "Cell", () => undefined);
    await settleDrawingOwners("d-f1");
    expect(contents).toEqual([]);
  });

  test("v0_39 Excalidraw's first change is the first write", async () => {
    const contents: string[] = [];
    const saver = new DrawingSaver({ saveContent: (c) => (contents.push(c), Promise.resolve()), saveFile: () => Promise.resolve() }, [], saved);
    saver.change(saved, {}); // the same scene handed back: nothing to write
    await saver.flush();
    expect(contents).toEqual([]);
    saver.change([...saved, stroke("new", { version: 1, versionNonce: 1 })], {});
    await saver.flush();
    expect(contents.length).toBe(1);
    saver.dispose();
  });
});

// Fix round 3 (review r2 F4): Undo after a scene import brings the photo back, and its bytes.
describe("v0_39 a photo's bytes outlive a scene import", () => {
  test("v0_39 failed photo → scene import → Undo: the old photo is sent from its kept bytes", async () => {
    let fail = true;
    const sent: { fileId: string; bytes: number[] }[] = [];
    const h = harness({
      saveFile: (fileId, _m, bytes) => (fail ? Promise.reject(new Error("no space")) : (sent.push({ fileId, bytes }), Promise.resolve())),
    });
    const old = image("i1", "f-undo", { version: 1, versionNonce: 1 });
    h.saver.change([old], photo("f-undo"));
    await h.saver.flush().catch(() => undefined);
    // A dropped drawing file replaces the scene and Excalidraw's files.
    h.saver.change([stroke("imported", { version: 1, versionNonce: 1 })], {});
    fail = false;
    await h.saver.flush();
    expect(sent).toEqual([]); // nothing refers to it now: not sent, not blocking
    // Undo restores the elements, not the files.
    h.saver.change([image("i1", "f-undo", { version: 2, versionNonce: 2 })], {});
    await h.saver.flush();
    expect(sent).toEqual([{ fileId: "f-undo", bytes: Array.from(PNG) }]);
    h.saver.dispose();
  });
});

// Fix round 4 (the user's decision of 2026-12-08): photos are stored first, then placed.
describe("v0_39 a photo is stored first, then placed", () => {
  /** A promise and its resolve/reject, to hold a step of an insert. */
  function gate() {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  }

  test("v0_39 a flush sends the scene first, then waits for a photo still being stored, then saves it placed", async () => {
    const scene = { elements: [stroke("s", { version: 1, versionNonce: 1 })] as Record<string, unknown>[], files: {} as DrawingFilesMap };
    const h = harness({ live: () => scene });
    h.saver.change(scene.elements, scene.files);
    const storing = gate();
    const insert = storing.promise.then(() => {
      // Placed only once stored: the editor's place() → markStored + updateScene.
      h.saver.markStored("f-new");
      scene.elements = [...scene.elements, image("img", "f-new", { version: 1, versionNonce: 1 })];
      scene.files = photo("f-new");
      h.saver.change(scene.elements, scene.files);
    });
    h.saver.track(insert);
    let done = false;
    const flushing = h.saver.flush().then(() => (done = true));
    await tick(100);
    expect(h.contents.length).toBe(1); // the scene went at once (review r3 G4)
    expect(done).toBe(false); // and the photo still being stored is waited for
    storing.resolve();
    await flushing;
    const last = JSON.parse(h.contents[h.contents.length - 1]) as { id: string; fileId?: string }[];
    expect(last.find((e) => e.id === "img")?.fileId).toBe("f-new");
    expect(h.files).toEqual([]); // stored by the insert, never sent again by the saver
    expect(h.saver.hasUnsaved()).toBe(false);
    h.saver.dispose();
  });

  test("v0_39 a left editor's saver places a photo whose insert finishes after it left, and saves it", async () => {
    const h = harness({ live: () => null });
    h.saver.change([stroke("s", { version: 1, versionNonce: 1 })], {});
    const storing = gate();
    h.saver.track(
      storing.promise.then(() => {
        h.saver.markStored("f-late");
        h.saver.place(image("img", "f-late", { x: 10, y: 20, width: 40, height: 30 }));
      }),
    );
    h.saver.detach(); // e.g. Ctrl+Shift+N opened another drawing
    const flushing = h.saver.flush();
    await tick(50);
    storing.resolve();
    await flushing;
    const last = JSON.parse(h.contents[h.contents.length - 1]) as Record<string, unknown>[];
    expect(last.map((e) => e.id)).toEqual(["s", "img"]);
    expect(h.saver.hasUnsaved()).toBe(false);
  });

  test("v0_39 a photo placed after the left editor's flush gave up is still saved", async () => {
    const h = harness({ live: () => null });
    h.saver.change([stroke("s", { version: 1, versionNonce: 1 })], {});
    h.saver.detach();
    await h.saver.flush();
    h.saver.markStored("f-later");
    h.saver.place(image("img", "f-later"));
    await tick(20);
    const last = JSON.parse(h.contents[h.contents.length - 1]) as Record<string, unknown>[];
    expect(last.map((e) => e.id)).toEqual(["s", "img"]);
    expect(h.saver.hasUnsaved()).toBe(false);
  });

  test("v0_39 a drawing image whose load ends after the editor left replaces the left scene, photos included (review r4 N3)", async () => {
    const h = harness({ live: () => null });
    h.saver.change([stroke("s", { version: 1, versionNonce: 1 })], {});
    const loading = gate();
    h.saver.track(
      loading.promise.then(() => h.saver.replaceScene([stroke("emb", { version: 1, versionNonce: 2 }), image("ei", "f-emb")], photo("f-emb"))),
    );
    h.saver.detach(); // the editor went away while the drawing image loaded
    const flushing = h.saver.flush(); // the left editor's owner, or a quit, waits for the load
    await tick(50);
    expect(h.contents.length).toBe(1); // the stroke; nothing of the load yet
    loading.resolve();
    await flushing;
    const last = JSON.parse(h.contents[h.contents.length - 1]) as Record<string, unknown>[];
    expect(last.map((e) => e.id)).toEqual(["emb", "ei"]);
    expect(h.files.map((f) => f.fileId)).toEqual(["f-emb"]);
    expect(h.saver.hasUnsaved()).toBe(false);
  });

  test("v0_39 an insert that fails to store places nothing and doesn't hold the flush", async () => {
    const h = harness({ live: () => null });
    h.saver.change([stroke("s", { version: 1, versionNonce: 1 })], {});
    h.saver.track(Promise.reject(new Error("no space")));
    await h.saver.flush();
    expect(h.saver.hasUnsaved()).toBe(false);
    h.saver.dispose();
  });

  test("v0_39 bytes Excalidraw handed over are let go once stored (review r3 G10)", async () => {
    const h = harness();
    h.saver.change([image("i1", "f-paste")], photo("f-paste"));
    await h.saver.flush();
    expect(h.files.map((f) => f.fileId)).toEqual(["f-paste"]);
    const held = (h.saver as unknown as { fileData: Map<string, unknown> }).fileData;
    expect(held.size).toBe(0);
    h.saver.dispose();
  });
});

// Fix round 4 (review r3 G5): a live image with no stored file is old data, a placeholder.
describe("v0_39 a photo the drawing never had stored never locks it", () => {
  test("v0_39 a live image with neither a stored file nor bytes doesn't hold Back, a quit or reopening", async () => {
    const { adoptDrawingSaver, settleDrawingOwners, isDrawingHeld } = await import("./drawingOwners");
    const legacy = [image("old", "never-saved", { version: 1, versionNonce: 1 }), image("ph", null as unknown as string, { version: 1, versionNonce: 1 })];
    const h = harness({ live: () => null, insertWaitMs: 300 });
    h.saver.change([...legacy, stroke("s", { version: 1, versionNonce: 1 })], {});
    const started = Date.now();
    await h.saver.flush();
    expect(Date.now() - started).toBeLessThan(250);
    expect(h.saver.hasUnsaved()).toBe(false);
    const un = registerCloseFlush(drawingCloseFlusher(() => h.saver, () => "Cell"));
    expect(await runQuitFlushes("quit", 2000)).toEqual({ outcome: "saved", reasons: [] });
    releaseCloseLocks();
    un();
    h.saver.change([...legacy, stroke("s", { version: 2, versionNonce: 2 })], {});
    adoptDrawingSaver("d-g5", h.saver, () => "Cell", () => undefined);
    await settleDrawingOwners("d-g5");
    expect(isDrawingHeld("d-g5")).toBe(false);
  });
});

// Fix round 3 (review r2 F17), kept by round 4: one deadline, on a monotonic clock.
describe("v0_39 the wait for a photo being added has one deadline", () => {
  test("v0_39 an insert finishing at 22 s of a 30 s wait succeeds; past 30 s fails", async () => {
    for (const finishAt of [22_000, 31_000]) {
      let t = 0;
      let finish!: () => void;
      const insert = new Promise<void>((r) => (finish = r));
      const h = harness({
        live: () => null,
        insertWaitMs: 30_000,
        now: () => t,
        sleep: (ms) => {
          // The insert ends during this wait: the clock stops there and the insert wakes the flush.
          if (t + ms >= finishAt) {
            t = finishAt;
            finish();
            return new Promise((r) => setTimeout(r, 1000));
          }
          t += ms;
          return Promise.resolve();
        },
      });
      h.saver.change([stroke("s", { version: 1, versionNonce: 1 })], {});
      h.saver.track(insert);
      let err: unknown = null;
      await h.saver.flush().catch((e: unknown) => (err = e));
      if (finishAt < 30_000) expect(err).toBeNull();
      else expect(String(err)).toContain("still being added");
      finish();
      h.saver.dispose();
    }
  });
});
