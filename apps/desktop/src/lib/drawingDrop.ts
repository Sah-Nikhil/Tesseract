// v0.39 fix round 5: files dropped on the Drawing editor.
//
// A drop reaches the editor two ways:
// - **From the OS (the real app).** `tauri.conf.json` has `dragDropEnabled: true`, which the
//   Canvas import needs, so on Windows a file dragged in from Explorer arrives only as Tauri's
//   `onDragDropEvent` (paths and a physical-pixel position), never as an HTML `drop` with
//   `File`s. The editor reads each image's bytes through Rust (`read_dropped_photo`) and adds it
//   like any other photo: stored first, then placed.
// - **As an HTML `drop`** (the browser mock and the visual tests). On Windows wry turns external
//   HTML drops off while `dragDropEnabled` is on, so in the real app this path rarely runs; it
//   stays for other platforms and for the mock.
//
// Both go through `planDrop`: each photo is added, the first PNG or SVG that carries an
// Excalidraw drawing is loaded as editable shapes, and everything else is named in one toast.
// When the open drawing already has shapes, the editor first asks "Replace this drawing?"
// (Replace / Add as photo / Cancel: `sceneDropNeedsAsking`, `sceneDropStep`).
// While a Drawing editor is open it claims OS drops (`claimOsFileDrops`), so a Canvas file-drop
// listener (`lib/use-file-drop.ts`) never imports the same files to the Canvas behind it.

import { isPhotoFile } from "./drawingPhotos";

/** The image types the editor adds as photos, by file extension (Excalidraw's own set, plus
 *  `.jfif`, the JPEG name Windows often gives images saved from the web). The Rust side
 *  (`read_dropped_photo`) accepts the same extensions. */
export const DROP_IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  avif: "image/avif",
};

/** The last part of a Windows or POSIX path. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** The photo type of a dropped path, from its extension; `null` for anything else. */
export function imageTypeOfPath(path: string): string | null {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return DROP_IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

export interface DroppedImagePath {
  path: string;
  name: string;
  mimeType: string;
}

/** Split an OS drop's paths into the images to read and the names of the rest. */
export function splitDroppedPaths(paths: readonly string[]): { images: DroppedImagePath[]; others: string[] } {
  const images: DroppedImagePath[] = [];
  const others: string[] = [];
  for (const path of paths) {
    const mimeType = imageTypeOfPath(path);
    if (mimeType) images.push({ path, name: baseName(path), mimeType });
    else others.push(baseName(path));
  }
  return { images, others };
}

/** Tauri's drop position is physical pixels from the webview's top-left; the page works in
 *  CSS pixels (`clientX`/`clientY`). */
export function dropPositionToClient(position: { x: number; y: number }, devicePixelRatio: number) {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: position.x / dpr, y: position.y / dpr };
}

/** Where a drop lands: the point itself when it is over the canvas, else the canvas's middle
 *  (a file let go over the toolbar still lands in view). */
export function dropPointIn(
  client: { x: number; y: number },
  rect: { left: number; top: number; width: number; height: number },
) {
  const inside = client.x >= rect.left && client.x <= rect.left + rect.width && client.y >= rect.top && client.y <= rect.top + rect.height;
  return inside ? client : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** What to do with the files of one drop. */
export interface DropPlan {
  /** A PNG or SVG carrying an Excalidraw drawing: loaded as editable shapes. */
  scene: File | null;
  /** Photos to add, in drop order. */
  photos: File[];
  /** Names of files not added (not images, or a second drawing image). */
  skipped: string[];
}

/**
 * Sort one drop's files (review r4 N2). Every photo is added; the first PNG or SVG carrying a
 * drawing is loaded (it replaces the scene, as Excalidraw's own drop does, so only one can be);
 * anything else is skipped by name. `skipped` starts with names already turned away (an OS drop's
 * non-image paths).
 */
export async function planDrop(
  files: readonly File[],
  isScene: (file: File) => Promise<boolean>,
  skipped: readonly string[] = [],
): Promise<DropPlan> {
  const plan: DropPlan = { scene: null, photos: [], skipped: [...skipped] };
  for (const file of files) {
    if (!isPhotoFile(file)) {
      plan.skipped.push(file.name);
      continue;
    }
    const sceneType = file.type === "image/png" || file.type === "image/svg+xml";
    let scene = false;
    if (sceneType) {
      try {
        scene = await isScene(file);
      } catch {
        scene = false;
      }
    }
    if (!scene) plan.photos.push(file);
    else if (!plan.scene) plan.scene = file;
    else plan.skipped.push(file.name);
  }
  return plan;
}

// --- A dropped drawing image over shapes already drawn (the user's decision of 2026-12-09) ------

/** Does the open drawing have shapes a dropped drawing image would replace? Erased elements
 *  don't count: an empty drawing (or one with everything erased) is replaced without asking. */
export function sceneDropNeedsAsking(elements: readonly { isDeleted?: boolean }[] | null): boolean {
  return !!elements && elements.some((e) => !e.isDeleted);
}

/** The answer to "Replace this drawing?": `ok` = Replace, `alt` = Add as photo. */
export type SceneDropAnswer = "ok" | "alt" | "cancel";

/**
 * What a drop does once the question is answered. Replace loads the drawing image as the new
 * scene; Add as photo stores it and places it like any other photo (first, where it was
 * dropped); Cancel adds nothing from the drop. The drop's other photos go with the answer.
 */
export function sceneDropStep(
  plan: Pick<DropPlan, "scene" | "photos">,
  answer: SceneDropAnswer,
): { scene: File | null; photos: File[] } | null {
  if (answer === "cancel") return null;
  if (answer === "alt" && plan.scene) return { scene: null, photos: [plan.scene, ...plan.photos] };
  return { scene: plan.scene, photos: [...plan.photos] };
}

/** The one toast naming what a drop didn't add. */
export function skippedMessage(names: readonly string[]): string {
  return `Not added: ${names.join(", ")}`;
}

// --- Who takes an OS file drop ------------------------------------------------------------------

let claims = 0;

/** A Drawing editor takes OS file drops while it is mounted; returns the release. */
export function claimOsFileDrops(): () => void {
  claims += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claims -= 1;
  };
}

/** Is a Drawing editor holding OS file drops? */
export function osFileDropsClaimed(): boolean {
  return claims > 0;
}

/** Does a Canvas import an OS drop? Not without a target or files, and never while a Drawing
 *  editor is open (the drop is the editor's). */
export function canvasTakesOsDrop(canvasId: string | undefined, paths: readonly string[]): boolean {
  return !!canvasId && paths.length > 0 && !osFileDropsClaimed();
}

/**
 * One drop seen twice. On some platforms a drop may reach both the HTML handler and Tauri's
 * listener; the second sighting of the same files at the same point, within `windowMs`, is
 * ignored, so a photo isn't placed twice.
 */
export class DropDeduper {
  private last: { key: string; x: number; y: number; at: number } | null = null;
  constructor(
    private readonly windowMs = 1000,
    private readonly slackPx = 3,
  ) {}

  /** `true` when this drop was already seen (skip it); otherwise it is recorded. */
  seen(names: readonly string[], point: { x: number; y: number }, now: number): boolean {
    const key = [...names].sort().join("\n");
    const l = this.last;
    if (
      l &&
      l.key === key &&
      now - l.at <= this.windowMs &&
      Math.abs(l.x - point.x) <= this.slackPx &&
      Math.abs(l.y - point.y) <= this.slackPx
    ) {
      return true;
    }
    this.last = { key, x: point.x, y: point.y, at: now };
    return false;
  }
}
