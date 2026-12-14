// v0.39 fix round 4 (the user's decision of 2026-12-08, ADR-0057): a photo is stored first, then
// placed.
//
// Tesseract adds every photo to a drawing itself — dropped, pasted, or chosen with the editor's
// "Add photo" button (Excalidraw's own image tool is switched off, so it never imports one). It
// reads the file, stores it as the drawing's attachment (`save_drawing_file`, keyed by the file
// id, a SHA-1 of the bytes as Excalidraw names photos), and only then puts the image element in
// the scene, pointing at that stored file. A photo is never on the canvas without its stored
// file; if storing fails, a "Couldn't add photo" toast says so and the drawing is unchanged.
//
// Three review rounds found photos lost in the gap when Excalidraw imported them and Tesseract
// followed along (`tmp/v0.39-review-astra-r3.md` G1–G5); there is no gap now.
//
// An insert (read → store → place) is tracked by the drawing's saver, so Back and a quit wait
// for it (bounded). If the editor goes away first, the insert still finishes and the left
// editor's saver places the photo. A photo stored but never placed (the app quit mid-insert) is
// an orphan: its attachment row stays with the drawing until the drawing is purged, but no
// element points at it, and the editor loads only the photos its scene refers to
// (`KNOWN_ISSUES.md` § v0.39).
//
// A PNG or SVG that carries an embedded Excalidraw drawing is not a photo: the editor loads it
// as editable shapes itself (`hasEmbeddedScene`, `lib/drawingDrop.ts`).

/** Photos are stored at most this size, longest side, like Excalidraw's own import (1440 px). */
export const PHOTO_MAX_SIDE = 1440;

/** Fix round 5 (review r4 N1): the most a photo may weigh once resized, as Excalidraw's own
 *  import refused (`MAX_ALLOWED_FILE_BYTES`, 4 MiB). GIF and SVG keep their bytes, so a large
 *  one is refused here instead of being sent over IPC and loaded on every open. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;

/** Refuse a photo heavier than `PHOTO_MAX_BYTES` (nothing is stored). */
export function checkPhotoSize(byteLength: number): void {
  if (byteLength > PHOTO_MAX_BYTES) {
    throw new Error(`the photo is larger than ${PHOTO_MAX_BYTES / (1024 * 1024)} MB, even resized`);
  }
}

/** A new photo is placed at most this size on the canvas, longest side, aspect kept. */
export const PHOTO_PLACED_MAX_SIDE = 400;

/** The PNG text-chunk keyword and SVG marker Excalidraw writes for an embedded drawing. */
const EXCALIDRAW_MIME = "application/vnd.excalidraw+json";

/** A photo ready to store: its bytes (resized), file id and pixel size. */
export interface PreparedPhoto {
  fileId: string;
  mimeType: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** Is this an image file Tesseract adds as a photo? (Excalidraw's supported image types.) */
export function isPhotoFile(f: { type: string } | null | undefined): boolean {
  return !!f && /^image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml|x-icon|avif)$/.test(f.type);
}

/**
 * Does this PNG or SVG carry an embedded Excalidraw drawing (Excalidraw's "export with scene")?
 * Such a file is a drawing, not a photo: Excalidraw loads it as editable shapes (review r3 G3).
 */
export function hasEmbeddedScene(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/svg+xml") {
    return new TextDecoder().decode(bytes).includes(`payload-type:${EXCALIDRAW_MIME}`);
  }
  if (mimeType !== "image/png") return false;
  // PNG: an 8-byte signature, then chunks of [length(4) type(4) data(length) crc(4)]. Excalidraw
  // writes a tEXt chunk whose keyword (up to a 0 byte) is its MIME type.
  let i = 8;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (i + 8 <= bytes.length) {
    const len = view.getUint32(i);
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const start = i + 8;
    if (type === "tEXt" && start + len <= bytes.length) {
      const data = bytes.subarray(start, start + len);
      const nul = data.indexOf(0);
      const keyword = String.fromCharCode(...data.subarray(0, nul < 0 ? data.length : nul));
      if (keyword === EXCALIDRAW_MIME) return true;
    }
    if (type === "IEND") break;
    i = start + len + 4;
  }
  return false;
}

/** SHA-1 hex of the bytes, as Excalidraw names photos (a random id if hashing isn't there). */
export async function photoFileId(bytes: Uint8Array): Promise<string> {
  try {
    const digest = await crypto.subtle.digest("SHA-1", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
}

/** Where and how big a photo of `width` × `height` pixels goes, centred on `at`. */
export function placedBox(width: number, height: number, at: { x: number; y: number }) {
  const scale = Math.min(1, PHOTO_PLACED_MAX_SIDE / Math.max(width, height, 1));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), width: w, height: h };
}

/** What adding one photo needs (the editor supplies the real ones; tests stand in). */
export interface InsertDeps {
  prepare: (file: Blob) => Promise<PreparedPhoto>;
  /** Store the photo in the Vault; rejects when it isn't stored. */
  store: (photo: PreparedPhoto) => Promise<unknown>;
  /** Put the stored photo in the scene at `box`. */
  place: (photo: PreparedPhoto, box: { x: number; y: number; width: number; height: number }) => void;
  /** Say it couldn't be added (the drawing is unchanged). */
  fail: (error: unknown) => void;
  /** Hand the insert to whoever must wait for it (the drawing's saver). */
  track: (insert: Promise<unknown>) => void;
}

/**
 * Add one photo: read it, store it, and only then place it. Never places a photo that isn't
 * stored. Resolves when done either way (never rejects).
 */
export function insertPhoto(file: Blob, at: { x: number; y: number }, deps: InsertDeps): Promise<void> {
  const run = (async () => {
    let photo: PreparedPhoto;
    try {
      photo = await deps.prepare(file);
    } catch (e) {
      deps.fail(e);
      return;
    }
    try {
      await deps.store(photo);
    } catch (e) {
      deps.fail(e);
      return;
    }
    // Fix round 5 (review r4 N5): a placing that throws after the store is said too, never an
    // unhandled rejection. The photo is then stored but not placed (`KNOWN_ISSUES.md` § v0.39).
    try {
      deps.place(photo, placedBox(photo.width, photo.height, at));
    } catch (e) {
      deps.fail(e);
    }
  })();
  deps.track(run);
  return run;
}

/** The photo as a data URL, for Excalidraw's `addFiles`. */
export function photoDataUrl(photo: PreparedPhoto): string {
  let bin = "";
  for (let i = 0; i < photo.bytes.length; i += 0x8000) bin += String.fromCharCode(...photo.bytes.subarray(i, i + 0x8000));
  return `data:${photo.mimeType};base64,${btoa(bin)}`;
}

/**
 * The type a photo is re-encoded as when it is scaled down. Only a JPEG becomes a JPEG: JPEG has
 * no transparency, so a transparent WebP, AVIF, PNG, icon or BMP turned into one would get a
 * black background (review r5 F4). WebP stays WebP; everything else becomes PNG (the webview
 * can't encode AVIF, BMP or icons).
 */
export function resizedPhotoType(mimeType: string): string {
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") return "image/jpeg";
  if (mimeType === "image/webp") return "image/webp";
  return "image/png";
}

// --- Browser-only: reading and resizing a file ------------------------------------------------

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("the file isn't an image this app can show"));
    };
    img.src = url;
  });
}

/**
 * Read a file into a photo ready to store: an image larger than `PHOTO_MAX_SIDE` is scaled down
 * (JPEG stays JPEG, WebP stays WebP, anything else becomes PNG: `resizedPhotoType`); SVG and GIF keep
 * their bytes. Rejects for a file the browser can't show, or one over `PHOTO_MAX_BYTES` after
 * resizing.
 */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
  const img = await loadImage(file);
  const width = img.naturalWidth || PHOTO_PLACED_MAX_SIDE;
  const height = img.naturalHeight || PHOTO_PLACED_MAX_SIDE;
  let mimeType = file.type;
  let bytes = new Uint8Array(await file.arrayBuffer());
  let size = { width, height };
  const keep = mimeType === "image/svg+xml" || mimeType === "image/gif";
  if (!keep && Math.max(width, height) > PHOTO_MAX_SIDE) {
    const scale = PHOTO_MAX_SIDE / Math.max(width, height);
    size = { width: Math.round(width * scale), height: Math.round(height * scale) };
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext("2d")?.drawImage(img, 0, 0, size.width, size.height);
    const wanted = resizedPhotoType(mimeType);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, wanted, 0.92));
    if (!blob) throw new Error("couldn't resize the photo");
    // A browser that can't encode the asked type hands back a PNG; name what it gave.
    mimeType = blob.type || wanted;
    bytes = new Uint8Array(await blob.arrayBuffer());
  }
  checkPhotoSize(bytes.length);
  return { fileId: await photoFileId(bytes), mimeType, bytes, ...size };
}
