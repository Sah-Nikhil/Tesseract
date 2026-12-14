// v0.39 Part 3 (ADR-0057): the photos dropped into a drawing.
//
// Excalidraw keeps an `image` element in the scene and its pixels apart, in `files`
// (`BinaryFiles`: fileId → { id, mimeType, dataURL, created }). The scene is the drawing's
// `content`; each photo is its own file in the Vault (`save_drawing_file`), read back with
// `drawing_files`. The Drawing editor, the card thumbnail and the picture render all load them
// through `loadDrawingFiles`, so all three show the same photo.

import { convertFileSrc } from "@tauri-apps/api/core";
import * as api from "./api";
import { settleNoteWrites } from "./noteWrites";

/** One photo as Excalidraw holds it (the fields we read and write of `BinaryFileData`). */
export interface DrawingFileData {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
}
export type DrawingFilesMap = Record<string, DrawingFileData>;

/** An element as far as photos care. */
interface ImageLike {
  type?: unknown;
  fileId?: unknown;
}

/** Every photo the scene refers to, erased elements included (undo can bring one back). */
export function referencedFileIds(elements: readonly unknown[]): string[] {
  const ids = new Set<string>();
  for (const el of elements) {
    const e = el as ImageLike | null;
    if (e && e.type === "image" && typeof e.fileId === "string" && e.fileId) ids.add(e.fileId);
  }
  return [...ids];
}

/** The photos a picture or thumbnail shows: those of live (not erased) image elements. */
export function liveFileIds(elements: readonly unknown[]): string[] {
  return referencedFileIds(elements.filter((e) => !(e as { isDeleted?: unknown } | null)?.isDeleted));
}

/** A data URL's bytes and its MIME type (`data:image/png;base64,…` or a percent-encoded one). */
export function dataUrlToBytes(dataURL: string): { mimeType: string; bytes: Uint8Array } {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(dataURL);
  if (!m) throw new Error("not a data URL");
  const mimeType = m[1] || "application/octet-stream";
  if (/;base64/i.test(m[2])) {
    const bin = atob(m[3]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mimeType, bytes };
  }
  return { mimeType, bytes: new TextEncoder().encode(decodeURIComponent(m[3])) };
}

/** Bytes as a base64 data URL. */
export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mimeType};base64,${btoa(bin)}`;
}

/** Read one stored photo off disk (the webview's asset URL) into a data URL. */
async function readFile(f: api.DrawingFile): Promise<string> {
  const res = await fetch(convertFileSrc(f.filePath));
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return bytesToDataUrl(new Uint8Array(await res.arrayBuffer()), f.mimeType);
}

export interface LoadOptions {
  /** Read only these photos (the rest of the listing is ignored). Default: every stored one. */
  only?: readonly string[];
  /**
   * v0.39 fix round 1 (review P2-6): fail when one of these photos is stored but can't be read.
   * The picture render passes its live photos, so a transient read failure fails that drawing
   * this pass (the next pass tries again) instead of saving a placeholder picture under the full
   * fingerprint. A photo with no stored row (never saved, like "Aetrix"'s) is not an error: it
   * renders as Excalidraw's placeholder, as it does in the editor.
   */
  required?: readonly string[];
}

/**
 * A drawing's stored photos, as Excalidraw's `files`. A photo that can't be read is left out
 * (Excalidraw then shows its placeholder) unless `required` names it; the listing itself failing
 * rejects, so the caller can say so.
 */
export async function loadDrawingFiles(drawingId: string, opts: LoadOptions = {}): Promise<DrawingFilesMap> {
  const rows = await api.drawingFiles(drawingId);
  const only = opts.only ? new Set(opts.only) : null;
  const required = new Set(opts.required ?? []);
  const out: DrawingFilesMap = {};
  await Promise.all(
    rows
      .filter((f) => !only || only.has(f.fileId))
      .map(async (f) => {
        try {
          out[f.fileId] = { id: f.fileId, mimeType: f.mimeType, dataURL: await readFile(f), created: 0 };
        } catch (e) {
          if (required.has(f.fileId)) {
            throw new Error(`couldn't read photo ${f.fileId}: ${e instanceof Error ? e.message : String(e)}`);
          }
          console.warn(`[tesseract] couldn't read drawing photo ${f.fileId}`, e);
        }
      }),
  );
  return out;
}

/** A small least-recently-used map: the newest `limit` entries are kept. */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly limit: number) {}
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, v: V): void {
    this.map.delete(key);
    this.map.set(key, v);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }
  delete(key: string): void {
    this.map.delete(key);
  }
  /** Is this exact value still the one cached under `key`? */
  holds(key: string, v: V): boolean {
    return this.map.get(key) === v;
  }
  get size(): number {
    return this.map.size;
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
}

/** How many drawings' thumbnail photos stay in memory (review P2-10). */
export const THUMB_CACHE_LIMIT = 12;

// The card thumbnails: one load per drawing and set of live photos, the most recent
// `THUMB_CACHE_LIMIT` kept. A card drawn just after the editor was left waits for that editor's
// photo saves still in flight (`save_drawing_file` is tracked like a body write), at most a few
// seconds. A result still missing a photo the scene refers to isn't kept, so the next render
// asks again.
const thumbCache = new BoundedCache<{ key: string; files: Promise<DrawingFilesMap> }>(THUMB_CACHE_LIMIT);

/** `loadDrawingFiles` for the thumbnails: only `fileIds` (the live photos), cached and bounded. */
export function drawingFilesForThumb(drawingId: string, fileIds: string[]): Promise<DrawingFilesMap> {
  const key = [...fileIds].sort().join(",");
  const hit = thumbCache.get(drawingId);
  if (hit && hit.key === key) return hit.files;
  const entry: { key: string; files: Promise<DrawingFilesMap> } = { key, files: Promise.resolve({}) };
  entry.files = settleNoteWrites(drawingId, 5000)
    .catch(() => undefined)
    .then(() => loadDrawingFiles(drawingId, { only: fileIds }))
    .then(
      (got) => {
        if (fileIds.some((id) => !got[id]) && thumbCache.holds(drawingId, entry)) thumbCache.delete(drawingId);
        return got;
      },
      (e: unknown) => {
        if (thumbCache.holds(drawingId, entry)) thumbCache.delete(drawingId);
        throw e;
      },
    );
  thumbCache.set(drawingId, entry);
  return entry.files;
}

/** For tests: the drawings whose thumbnail photos are cached, oldest first. */
export function thumbCacheKeys(): string[] {
  return thumbCache.keys();
}

/**
 * Fix round 2 (review R9): a photo that downloaded fine can still fail to decode (empty or
 * truncated bytes, memory pressure). Excalidraw's export then quietly leaves it out, and the
 * picture would be saved under the full fingerprint without its photo. Every required photo that
 * was loaded must decode before a render is accepted; one that doesn't fails that drawing for this
 * pass. Required photos with no stored file (never saved) aren't checked: they show Excalidraw's
 * placeholder by design.
 */
export async function requireDecodable(
  files: DrawingFilesMap,
  required: readonly string[],
  decode: (dataURL: string) => Promise<void>,
): Promise<void> {
  for (const id of required) {
    const f = files[id];
    if (!f) continue;
    try {
      await decode(f.dataURL);
    } catch (e) {
      throw new Error(`couldn't decode photo ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
