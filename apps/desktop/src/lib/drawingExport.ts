// v0.39 Part 2 (ADR-0057): a drawing's picture, drawn by Excalidraw's stable export.
//
// Loaded lazily by `lib/drawingPicture.ts`, so Excalidraw is never pulled into a test or a
// screen that doesn't draw.

import { exportToBlob } from "@excalidraw/excalidraw";

// Excalidraw's types don't resolve for ESLint's type-aware rules (the same boundary as
// `components/ObjectCard.tsx`'s DrawingThumb); `tsc` checks this file against them.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import type { DrawingFilesMap } from "./drawingFiles";

/** The picture's longest side, in pixels. Smaller drawings stay at their own size. */
export const PICTURE_MAX_SIDE = 1024;

/**
 * The picture's background. Not a UI colour (so not a token): it is pixel data for the vision
 * model, which reads dark strokes on white, whatever theme the app is in.
 */
const PICTURE_BACKGROUND = "#ffffff";

/** The live (not erased) elements. */
export function liveElements(elements: readonly unknown[]): unknown[] {
  return elements.filter((e) => !(e as { isDeleted?: unknown } | null)?.isDeleted);
}

/**
 * Fix round 3 (review r2 F12): Excalidraw's export loads each photo itself (`new Image()`, all at
 * once), and if a load fails it draws a placeholder and says nothing. A photo that decoded fine a
 * moment before can still fail there (memory pressure with several large photos). So the render
 * watches the export's own image loads: every required photo must have loaded in the export, or
 * the PNG is refused and that drawing waits for the next pass.
 */
export async function watchImageLoads<T>(
  requiredDataUrls: ReadonlySet<string>,
  run: () => Promise<T>,
): Promise<T> {
  if (requiredDataUrls.size === 0) return run();
  const Real = window.Image;
  const loaded = new Set<string>();
  const failed = new Set<string>();
  class Watched extends Real {
    constructor(width?: number, height?: number) {
      super(width, height);
      this.addEventListener("load", () => {
        if (requiredDataUrls.has(this.src)) loaded.add(this.src);
      });
      this.addEventListener("error", () => {
        if (requiredDataUrls.has(this.src)) failed.add(this.src);
      });
    }
  }
  window.Image = Watched;
  let result: T;
  try {
    result = await run();
  } finally {
    window.Image = Real;
  }
  const missing = [...requiredDataUrls].filter((u) => failed.has(u) || !loaded.has(u)).length;
  if (missing > 0) throw new Error(`${missing} photo(s) didn't load in the export`);
  return result;
}

/** The drawing as a PNG: white background, erased strokes left out, photos included — every
 *  live photo in `files` loaded by the export itself, or it rejects (review r2 F12). */
export async function renderDrawingPng(elements: unknown[], files: DrawingFilesMap): Promise<number[]> {
  const live = liveElements(elements);
  if (live.length === 0) throw new Error("nothing to draw");
  const required = new Set<string>();
  for (const el of live) {
    const e = el as { type?: unknown; fileId?: unknown };
    if (e.type === "image" && typeof e.fileId === "string" && files[e.fileId]) required.add(files[e.fileId].dataURL);
  }
  const blob = await watchImageLoads<Blob>(required, () =>
    exportToBlob({
      // Excalidraw's element union isn't vendored here (ADR-0010 keeps its footprint small);
      // the scene came out of `objects.content`, which only Excalidraw wrote.
      elements: live as Parameters<typeof exportToBlob>[0]["elements"],
      appState: { exportBackground: true, viewBackgroundColor: PICTURE_BACKGROUND, exportWithDarkMode: false },
      files: files as unknown as Parameters<typeof exportToBlob>[0]["files"],
      mimeType: "image/png",
      maxWidthOrHeight: PICTURE_MAX_SIDE,
    }),
  );
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

/** Decode a photo the way the export will (review R9); rejects when the browser can't. */
export async function decodeImage(dataURL: string): Promise<void> {
  const img = new Image();
  img.src = dataURL;
  // Rejects for empty, truncated or non-image bytes. (No size check: an SVG without width and
  // height decodes with no natural size, and Excalidraw still draws it.)
  await img.decode();
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
