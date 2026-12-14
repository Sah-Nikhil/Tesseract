import { describe, expect, test } from "bun:test";

import {
  DropDeduper,
  baseName,
  canvasTakesOsDrop,
  claimOsFileDrops,
  dropPointIn,
  dropPositionToClient,
  imageTypeOfPath,
  osFileDropsClaimed,
  planDrop,
  sceneDropNeedsAsking,
  sceneDropStep,
  skippedMessage,
  splitDroppedPaths,
} from "./drawingDrop";

const file = (name: string, type: string) => new File([new Uint8Array([1])], name, { type });

describe("v0_39 files dropped from the OS on a drawing (fix round 5)", () => {
  test("v0_39 dropped paths split into images (by extension, any case) and the names of the rest", () => {
    expect(baseName(String.raw`C:\Users\me\Pictures\Cat.JPG`)).toBe("Cat.JPG");
    expect(baseName("/home/me/a.png")).toBe("a.png");
    expect(imageTypeOfPath(String.raw`C:\x\Cat.JPG`)).toBe("image/jpeg");
    expect(imageTypeOfPath(String.raw`C:\x\saved-from-web.JFIF`)).toBe("image/jpeg");
    expect(imageTypeOfPath(String.raw`C:\x\plan.svg`)).toBe("image/svg+xml");
    expect(imageTypeOfPath(String.raw`C:\x\.png`)).toBeNull(); // a dot-file, no extension
    expect(imageTypeOfPath(String.raw`C:\x\notes.pdf`)).toBeNull();
    expect(imageTypeOfPath(String.raw`C:\x.png\README`)).toBeNull(); // the folder's dot doesn't count
    const { images, others } = splitDroppedPaths([String.raw`C:\a\one.png`, String.raw`C:\a\notes.pdf`, "/b/two.WEBP", String.raw`C:\a\scene.excalidraw`]);
    expect(images).toEqual([
      { path: String.raw`C:\a\one.png`, name: "one.png", mimeType: "image/png" },
      { path: "/b/two.WEBP", name: "two.WEBP", mimeType: "image/webp" },
    ]);
    expect(others).toEqual(["notes.pdf", "scene.excalidraw"]);
  });

  test("v0_39 a drop's physical position maps to client pixels, and off the canvas to its middle", () => {
    expect(dropPositionToClient({ x: 1500, y: 900 }, 1.5)).toEqual({ x: 1000, y: 600 });
    expect(dropPositionToClient({ x: 300, y: 200 }, 1)).toEqual({ x: 300, y: 200 });
    expect(dropPositionToClient({ x: 300, y: 200 }, 0)).toEqual({ x: 300, y: 200 }); // no ratio: 1
    const canvas = { left: 0, top: 80, width: 1000, height: 600 };
    expect(dropPointIn({ x: 400, y: 300 }, canvas)).toEqual({ x: 400, y: 300 });
    expect(dropPointIn({ x: 400, y: 40 }, canvas)).toEqual({ x: 500, y: 380 }); // over the toolbar
  });

  test("v0_39 every photo of a drop is added, one drawing image is loaded, the rest named (review r4 N2)", async () => {
    const scenes = new Set(["scene-a.png", "scene-b.svg"]);
    const isScene = (f: File) => Promise.resolve(scenes.has(f.name));
    const plan = await planDrop(
      [
        file("one.png", "image/png"),
        file("scene-a.png", "image/png"),
        file("notes.txt", "text/plain"),
        file("two.jpg", "image/jpeg"),
        file("scene-b.svg", "image/svg+xml"),
      ],
      isScene,
      ["report.pdf"],
    );
    expect(plan.scene?.name).toBe("scene-a.png");
    expect(plan.photos.map((f) => f.name)).toEqual(["one.png", "two.jpg"]);
    expect(plan.skipped).toEqual(["report.pdf", "notes.txt", "scene-b.svg"]);
    expect(skippedMessage(plan.skipped)).toBe("Not added: report.pdf, notes.txt, scene-b.svg");
    // A scene file that isn't first is still a scene; a JPEG is never asked about.
    const asked: string[] = [];
    const plan2 = await planDrop([file("a.jpg", "image/jpeg"), file("scene-a.png", "image/png")], (f) => (asked.push(f.name), isScene(f)));
    expect(plan2.scene?.name).toBe("scene-a.png");
    expect(plan2.photos.map((f) => f.name)).toEqual(["a.jpg"]);
    expect(asked).toEqual(["scene-a.png"]);
    // A file that can't be read for the check is a photo.
    const plan3 = await planDrop([file("x.png", "image/png")], () => Promise.reject(new Error("unreadable")));
    expect(plan3.photos.length).toBe(1);
  });

  test("v0_39 a Canvas's file-drop listener is inert while a Drawing editor is open", () => {
    const path = [String.raw`C:\a\one.png`];
    expect(osFileDropsClaimed()).toBe(false);
    expect(canvasTakesOsDrop("inbox", path)).toBe(true);
    const release = claimOsFileDrops();
    expect(canvasTakesOsDrop("inbox", path)).toBe(false);
    // A second editor (keyed remount) overlapping the first: still claimed until both release.
    const release2 = claimOsFileDrops();
    release();
    release(); // a double release doesn't free the other editor's claim
    expect(canvasTakesOsDrop("inbox", path)).toBe(false);
    release2();
    expect(canvasTakesOsDrop("inbox", path)).toBe(true);
    expect(canvasTakesOsDrop(undefined, path)).toBe(false);
    expect(canvasTakesOsDrop("inbox", [])).toBe(false);
  });

  test("v0_39 one drop seen by both the HTML handler and Tauri is taken once", () => {
    const d = new DropDeduper(1000, 3);
    expect(d.seen(["b.png", "a.png"], { x: 100, y: 100 }, 0)).toBe(false);
    expect(d.seen(["a.png", "b.png"], { x: 101.5, y: 99 }, 400)).toBe(true); // same drop, rounding
    expect(d.seen(["a.png", "b.png"], { x: 300, y: 100 }, 500)).toBe(false); // elsewhere: a new drop
    expect(d.seen(["a.png", "b.png"], { x: 300, y: 100 }, 1600)).toBe(false); // later: a new drop
    expect(d.seen(["c.png"], { x: 300, y: 100 }, 1700)).toBe(false); // other files
  });
});

describe("v0_39 a drawing image dropped over shapes asks first (the user's decision of 2026-12-09)", () => {
  test("v0_39 only a drawing with live shapes asks; an empty or all-erased one is replaced at once", () => {
    expect(sceneDropNeedsAsking([])).toBe(false);
    expect(sceneDropNeedsAsking(null)).toBe(false);
    expect(sceneDropNeedsAsking([{ isDeleted: true }, { isDeleted: true }])).toBe(false);
    expect(sceneDropNeedsAsking([{ isDeleted: true }, { isDeleted: false }])).toBe(true);
    expect(sceneDropNeedsAsking([{}])).toBe(true);
  });

  test("v0_39 Replace loads the scene, Add as photo stores it as the first photo, Cancel adds nothing", () => {
    const scene = file("scene.png", "image/png");
    const photo = file("cat.jpg", "image/jpeg");
    const plan = { scene, photos: [photo] };
    expect(sceneDropStep(plan, "ok")).toEqual({ scene, photos: [photo] });
    expect(sceneDropStep(plan, "alt")).toEqual({ scene: null, photos: [scene, photo] });
    expect(sceneDropStep(plan, "cancel")).toBeNull();
  });
});
