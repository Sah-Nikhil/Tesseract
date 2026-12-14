import { describe, expect, test } from "bun:test";

import {
  PHOTO_MAX_BYTES,
  checkPhotoSize,
  hasEmbeddedScene,
  insertPhoto,
  isPhotoFile,
  photoFileId,
  placedBox,
  resizedPhotoType,
  type InsertDeps,
  type PreparedPhoto,
} from "./drawingPhotos";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** A PNG-shaped byte run: the signature, then chunks (no real pixels; CRCs zeroed). */
function png(chunks: { type: string; data: Uint8Array }[]): Uint8Array {
  const out: number[] = [...SIGNATURE];
  for (const c of chunks) {
    const n = c.data.length;
    out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
    for (const ch of c.type) out.push(ch.charCodeAt(0));
    out.push(...c.data, 0, 0, 0, 0);
  }
  return new Uint8Array(out);
}
const text = (s: string) => new TextEncoder().encode(s);
const IHDR = { type: "IHDR", data: new Uint8Array(13) };
const IEND = { type: "IEND", data: new Uint8Array(0) };

describe("v0_39 a PNG or SVG carrying a drawing is a drawing, not a photo (review r3 G3)", () => {
  test("v0_39 a PNG with Excalidraw's text chunk carries a scene; a plain one doesn't", () => {
    const scene = png([IHDR, { type: "tEXt", data: text('application/vnd.excalidraw+json\0{"type":"excalidraw"}') }, IEND]);
    expect(hasEmbeddedScene(scene, "image/png")).toBe(true);
    const other = png([IHDR, { type: "tEXt", data: text("Software\0paint") }, IEND]);
    expect(hasEmbeddedScene(other, "image/png")).toBe(false);
    expect(hasEmbeddedScene(png([IHDR, IEND]), "image/png")).toBe(false);
    // A chunk after IEND doesn't count, and neither does a JPEG.
    expect(hasEmbeddedScene(png([IHDR, IEND, { type: "tEXt", data: text("application/vnd.excalidraw+json\0{}") }]), "image/png")).toBe(false);
    expect(hasEmbeddedScene(scene, "image/jpeg")).toBe(false);
  });

  test("v0_39 an SVG exported with its scene carries one; a plain SVG doesn't", () => {
    const withScene = text('<svg><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-start -->x</svg>');
    expect(hasEmbeddedScene(withScene, "image/svg+xml")).toBe(true);
    expect(hasEmbeddedScene(text("<svg><rect/></svg>"), "image/svg+xml")).toBe(false);
  });

  test("v0_39 a cut-off PNG is read without throwing", () => {
    const cut = png([IHDR, { type: "tEXt", data: text("application/vnd.excalidraw+json\0{}") }]).subarray(0, 30);
    expect(hasEmbeddedScene(cut, "image/png")).toBe(false);
  });
});

describe("v0_39 photo files, ids and placement", () => {
  test("v0_39 image files are photos; other files aren't", () => {
    expect(["image/png", "image/jpeg", "image/svg+xml", "image/webp", "image/gif"].every((type) => isPhotoFile({ type }))).toBe(true);
    expect(isPhotoFile({ type: "application/json" })).toBe(false);
    expect(isPhotoFile({ type: "" })).toBe(false);
  });

  test("v0_39 a scaled-down photo keeps transparency: only a JPEG becomes a JPEG (review r5 F4)", () => {
    expect(resizedPhotoType("image/jpeg")).toBe("image/jpeg");
    expect(resizedPhotoType("image/webp")).toBe("image/webp");
    expect(resizedPhotoType("image/avif")).toBe("image/png");
    expect(resizedPhotoType("image/png")).toBe("image/png");
    expect(resizedPhotoType("image/bmp")).toBe("image/png");
    expect(resizedPhotoType("image/x-icon")).toBe("image/png");
  });

  test("v0_39 a photo's id is the SHA-1 of its bytes, so the same photo is stored once", async () => {
    expect(await photoFileId(text("abc"))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  });

  test("v0_39 a photo is placed centred on the point, its longest side at most 400, aspect kept", () => {
    expect(placedBox(1200, 600, { x: 100, y: 100 })).toEqual({ x: -100, y: 0, width: 400, height: 200 });
    expect(placedBox(120, 80, { x: 0, y: 0 })).toEqual({ x: -60, y: -40, width: 120, height: 80 });
  });
});

describe("v0_39 a photo is stored first, then placed", () => {
  const prepared: PreparedPhoto = { fileId: "f1", mimeType: "image/png", bytes: new Uint8Array([1, 2]), width: 100, height: 50 };

  function deps(over: Partial<InsertDeps> = {}) {
    const log: string[] = [];
    const tracked: Promise<unknown>[] = [];
    const d: InsertDeps = {
      prepare: () => (log.push("prepare"), Promise.resolve(prepared)),
      store: () => (log.push("store"), Promise.resolve()),
      place: (p, box) => log.push(`place ${p.fileId} ${box.x},${box.y},${box.width}x${box.height}`),
      fail: (e) => log.push(`fail ${e instanceof Error ? e.message : String(e)}`),
      track: (run) => tracked.push(run),
      ...over,
    };
    return { d, log, tracked };
  }

  test("v0_39 stored, then placed at the point; the insert is tracked from the start", async () => {
    let storeDone!: () => void;
    const { d, log, tracked } = deps({ store: () => (log.push("store"), new Promise<void>((r) => (storeDone = r))) });
    const run = insertPhoto(new Blob([]), { x: 50, y: 25 }, d);
    expect(tracked.length).toBe(1);
    await new Promise((r) => setTimeout(r, 5));
    expect(log).toEqual(["prepare", "store"]); // not placed while storing
    storeDone();
    await run;
    expect(log).toEqual(["prepare", "store", "place f1 0,0,100x50"]);
  });

  test("v0_39 a store that fails places nothing and says so (review r3 G2)", async () => {
    const { d, log } = deps({ store: () => Promise.reject(new Error("no space")) });
    await insertPhoto(new Blob([]), { x: 0, y: 0 }, d);
    expect(log).toEqual(["prepare", "fail no space"]);
  });

  test("v0_39 a file that can't be read places nothing and says so", async () => {
    const { d, log } = deps({ prepare: () => Promise.reject(new Error("not an image")) });
    await insertPhoto(new Blob([]), { x: 0, y: 0 }, d);
    expect(log).toEqual(["fail not an image"]);
  });

  test("v0_39 a placing that throws after the store is said, never an unhandled rejection (review r4 N5)", async () => {
    const { d, log } = deps({
      place: () => {
        throw new Error("updateScene broke");
      },
    });
    await insertPhoto(new Blob([]), { x: 0, y: 0 }, d); // resolves; doesn't reject
    expect(log).toEqual(["prepare", "store", "fail updateScene broke"]);
  });
});

describe("v0_39 a photo over Excalidraw's 4 MiB is refused before it is stored (review r4 N1)", () => {
  test("v0_39 4 MiB passes, one byte more is refused with the limit named", () => {
    expect(PHOTO_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(() => checkPhotoSize(PHOTO_MAX_BYTES)).not.toThrow();
    expect(() => checkPhotoSize(PHOTO_MAX_BYTES + 1)).toThrow("larger than 4 MB");
  });

  test("v0_39 a refused photo is never stored or placed; the toast says why", async () => {
    const log: string[] = [];
    await insertPhoto(
      new Blob([]),
      { x: 0, y: 0 },
      {
        // As `preparePhoto` ends: the size check runs on the bytes it would store.
        prepare: () =>
          Promise.resolve().then(() => {
            checkPhotoSize(PHOTO_MAX_BYTES + 1);
            return { fileId: "big", mimeType: "image/gif", bytes: new Uint8Array(0), width: 1, height: 1 };
          }),
        store: () => (log.push("store"), Promise.resolve()),
        place: () => log.push("place"),
        fail: (e) => log.push(`fail ${e instanceof Error ? e.message : String(e)}`),
        track: () => undefined,
      },
    );
    expect(log).toEqual(["fail the photo is larger than 4 MB, even resized"]);
  });
});
