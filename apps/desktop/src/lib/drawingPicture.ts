// v0.39 Part 2 (ADR-0057): a drawing is read from its picture, and only the frontend can draw
// that picture (Rust can't render Excalidraw). Two triggers:
// - leaving the Drawing editor, after its saves landed;
// - a startup pass, once the Vault is ready: every drawing Rust lists, one at a time, in the
//   background. A drawing that fails to render is skipped and the pass goes on.
// Rendering is never part of a close or quit: a drawing changed just before quitting is read by
// the next startup pass.
//
// Fix round 1 (review P2-7): the scene drawn and the fingerprint sent come from ONE read,
// `drawing_picture_source` (Rust takes both from the same DB snapshot; null = the stored picture
// is current). Asking for the fingerprint and loading the scene separately let an edit, and an
// Undo back, land in between, so the picture of one scene was saved under another's fingerprint.
// The startup pass still lists through `drawings_needing_picture`, then reads each source.
//
// Fix round 1 (review P2-6): the photos of live image elements must all be read, or that drawing
// fails this pass (`required`), so a transient read failure never becomes a placeholder picture.
//
// Renders run one after another through one queue, whichever trigger asked. Excalidraw itself
// is loaded lazily (`./drawingExport`), so this file has no Excalidraw import and its logic is
// tested with stand-ins.

import type { DrawingFilesMap } from "./drawingFiles";

export interface PictureDeps {
  /** `drawings_needing_picture`: which drawings to look at (their fingerprints aren't used). */
  list: () => Promise<{ id: string; fingerprint: string }[]>;
  /** `drawing_picture_source`: the stored scene and its fingerprint, or null (picture current). */
  source: (id: string) => Promise<{ fingerprint: string; content: string } | null>;
  /** The photos of these live image elements, every stored one read (or reject). */
  files: (id: string, liveFileIds: string[]) => Promise<DrawingFilesMap>;
  /** The picture's PNG bytes. */
  render: (elements: unknown[], files: DrawingFilesMap) => Promise<number[]>;
  /** `save_drawing_picture`: false when the drawing changed since the fingerprint. */
  save: (id: string, fingerprint: string, bytes: number[]) => Promise<boolean>;
}

export type PictureOutcome = "current" | "saved" | "stale";

let chain: Promise<unknown> = Promise.resolve();

/** Run `task` after every render already queued; one render at a time. */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const turn = chain.then(task, task);
  chain = turn.catch(() => undefined);
  return turn;
}

/** `objects.content` as an element array; anything else is an empty scene. */
export function parseScene(content: string | null): unknown[] {
  try {
    const els: unknown = content ? JSON.parse(content) : [];
    return Array.isArray(els) ? els : [];
  } catch {
    return [];
  }
}

/** The photos of live (not erased) image elements. */
function liveFiles(elements: unknown[]): string[] {
  const ids = new Set<string>();
  for (const el of elements) {
    const e = el as { type?: unknown; fileId?: unknown; isDeleted?: unknown } | null;
    if (e && !e.isDeleted && e.type === "image" && typeof e.fileId === "string" && e.fileId) ids.add(e.fileId);
  }
  return [...ids];
}

/** Draw the drawing as Rust has it now, if Rust says its picture is out of date. */
function drawOne(id: string, deps: PictureDeps): Promise<PictureOutcome> {
  return serial(async () => {
    const src = await deps.source(id);
    if (!src) return "current";
    const elements = parseScene(src.content);
    const files = await deps.files(id, liveFiles(elements));
    const bytes = await deps.render(elements, files);
    if (!(await deps.save(id, src.fingerprint, bytes))) return "stale";
    publishedPicture(id);
    return "saved";
  });
}

// Fix round 2 (review R6): an open Drawing editor hears when a picture of its drawing is saved
// (by a leave render or the startup pass), so it follows that picture's reading even when it
// opened before the picture existed.
const pictureListeners = new Set<(id: string) => void>();

/** Call `l` with a drawing's id each time a new picture of it is saved. */
export function onPicturePublished(l: (id: string) => void): () => void {
  pictureListeners.add(l);
  return () => {
    pictureListeners.delete(l);
  };
}

function publishedPicture(id: string): void {
  for (const l of [...pictureListeners]) {
    try {
      l(id);
    } catch (e) {
      console.warn("[tesseract] picture listener", e);
    }
  }
}

/** The Drawing editor was left (its saves have landed): draw only if Rust says so. */
export function pictureAfterLeave(id: string, deps: PictureDeps): Promise<PictureOutcome> {
  return drawOne(id, deps);
}

export interface PassReport {
  saved: string[];
  stale: string[];
  current: string[];
  failed: { id: string; error: string }[];
}

/** Every drawing Rust lists, one at a time; a failure skips that drawing only. */
export async function picturePass(deps: PictureDeps): Promise<PassReport> {
  const report: PassReport = { saved: [], stale: [], current: [], failed: [] };
  const todo = await deps.list();
  for (const { id } of todo) {
    try {
      report[await drawOne(id, deps)].push(id);
    } catch (e) {
      report.failed.push({ id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}

/** The app's own wiring: the Tauri commands and Excalidraw's export. */
export async function appPictureDeps(): Promise<PictureDeps> {
  const [api, files, exporter] = await Promise.all([import("./api"), import("./drawingFiles"), import("./drawingExport")]);
  return {
    list: api.drawingsNeedingPicture,
    source: api.drawingPictureSource,
    files: async (id, live) => {
      const loaded = await files.loadDrawingFiles(id, { only: live, required: live });
      await files.requireDecodable(loaded, live, exporter.decodeImage);
      return loaded;
    },
    render: exporter.renderDrawingPng,
    save: api.saveDrawingPicture,
  };
}

/** Leaving the editor, in the app: never throws (a failure waits for the next startup pass). */
export function renderPictureAfterLeave(id: string): void {
  void appPictureDeps()
    .then((deps) => pictureAfterLeave(id, deps))
    .catch((e: unknown) => console.warn(`[tesseract] drawing picture for ${id}`, e));
}

/** How long after the Vault is ready the startup pass begins. */
export const PICTURE_PASS_DELAY_MS = 3000;

let passStarted = false;

/** The startup pass, once per app run. */
export function startPicturePass(): void {
  if (passStarted) return;
  passStarted = true;
  void appPictureDeps()
    .then(picturePass)
    .then((r) => {
      for (const f of r.failed) console.warn(`[tesseract] drawing picture for ${f.id} failed: ${f.error}`);
    })
    .catch((e: unknown) => console.warn("[tesseract] drawing picture pass", e));
}
