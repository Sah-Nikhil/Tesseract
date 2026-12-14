// v0.39 Parts 3 and 4 (ADR-0057): how the Drawing editor saves.
//
// - The scene (`content`) is saved 600 ms after the last change, one save after another.
// - `flush()` runs the pending scene save now, sends any photo Excalidraw brought in that isn't
//   stored yet, waits for photos still being added, and resolves only once Rust has stored all
//   of it — or rejects with why not. Leaving the editor and the close flush
//   (`registerCloseFlush`, Part 4) both wait on it, so ✕, tray Quit and the updater's restart no
//   longer drop the last strokes.
// - A failed scene save is re-armed for the next flush only if nothing newer was drawn since
//   (the same rule as v0.36 fix round 15's `revision`): an older scene re-sent after a newer one
//   saved would overwrite it.
//
// Fix round 3 (review r2 F1): **the stored scene is the starting point.** The saver starts from
// the scene the editor loaded, already acknowledged, and reads the editor's live scene only once
// Excalidraw has handed over its first one. A saver that never saw a change writes nothing.
//
// Fix round 4 (the user's decision of 2026-12-08, ADR-0057: **a photo is stored first, then
// placed**). Tesseract adds photos itself (`lib/drawingPhotos.ts`): it stores the file, and only
// then puts the image element in the scene, already pointing at a stored file. So the saver no
// longer tracks imports at all. What it still does for photos:
// - an insert still in flight (read → store → place) is `track`ed, and a flush waits for it,
//   within one monotonic deadline, after sending the scene;
// - a placed photo is `markStored`, so it is never sent again;
// - files that arrive with a scene rather than through an insert (a dropped drawing image's own
//   photos, pasted Excalidraw elements) are held by file id until Rust has them, then let go
//   (review r3 G10), and sent;
//   a failed send is retried and, while its image is live, fails the flush;
// - an image whose photo is neither stored nor held (old data, or lost before this phase) is a
//   placeholder: it never holds Back, a quit or a reopen (review r3 G5).
//
// No React here, so it can be tested with stand-in saves.

import { dataUrlToBytes, referencedFileIds, type DrawingFilesMap } from "./drawingFiles";
import type { CloseMode } from "./closeFlush";

export const DRAWING_SAVE_DELAY_MS = 600;

/** How long a flush waits for photos still being added (one monotonic deadline per flush). */
export const INSERT_WAIT_MS = 30_000;

/** A flush gives up after this many scene changes arriving while it saves. */
const MAX_UNSTABLE_ROUNDS = 50;

export interface DrawingSaveDeps {
  /** Store the scene (`update_object`'s content); rejects when it isn't stored. */
  saveContent: (content: string) => Promise<unknown>;
  /** Store one photo (`save_drawing_file`); rejects when it isn't stored. */
  saveFile: (fileId: string, mimeType: string, bytes: number[]) => Promise<unknown>;
  /** A save landed (refresh the card thumbnails). */
  onSaved?: () => void;
  /** A save failed (say so); the saver keeps what it couldn't store for the next flush. */
  onError?: (what: "drawing" | "photo", error: unknown) => void;
  delayMs?: number;
  /**
   * The editor's live scene and files (Excalidraw's API), read by every round of a flush once
   * the editor is ready. `elements: null` means "don't read the scene" (a left editor, whose
   * Excalidraw has emptied its scene).
   */
  live?: () => { elements: readonly unknown[] | null; files: DrawingFilesMap | null } | null;
  /** How long a flush waits for photos still being added. */
  insertWaitMs?: number;
  /** A monotonic clock in ms (tests pass a fake one). */
  now?: () => number;
  /** Wait `ms` (tests pass a fake one that moves the fake clock). */
  sleep?: (ms: number) => Promise<void>;
}

interface Snapshot {
  elements: readonly unknown[];
  rev: number;
}

type Element = Record<string, unknown>;

/**
 * What makes two scenes the same: each element's id and Excalidraw's `version`/`versionNonce`,
 * which Excalidraw bumps on every edit. Elements without a version (hand-built ones) fall back to
 * their JSON.
 */
export function sceneKey(elements: readonly unknown[]): string {
  const parts: string[] = [];
  for (const el of elements) {
    const e = el as Element | null;
    if (e && typeof e.version === "number")
      parts.push(`${String(e.id)}:${e.version}:${String(e.versionNonce)}:${e.isDeleted === true ? "x" : ""}`);
    else parts.push(JSON.stringify(el));
  }
  return parts.join("|");
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class DrawingSaver {
  private readonly deps: DrawingSaveDeps;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The newest scene not yet handed to a save. */
  private pending: Snapshot | null = null;
  /** Bumped on every change: the newest scene's number (0 = the scene as loaded). */
  private rev = 0;
  /** The newest scene number handed to a save. */
  private sentRev = 0;
  /** Scene saves, one after another; never rejects (each job reports through `contentError`). */
  private queue: Promise<void> = Promise.resolve();
  /** Why the newest scene save failed; null once a save at least as new landed. */
  private contentError: string | null = null;
  /** Photos stored (loaded with the drawing, placed by Tesseract, or sent and acknowledged). */
  private readonly storedFiles: Set<string>;
  /** Photo sends in flight. */
  private readonly sendingFiles = new Map<string, Promise<void>>();
  /** Photos whose send failed, with why: sent again by the next flush. */
  private readonly failedFiles = new Map<string, string>();
  /** Bytes of photos Excalidraw brought in, by file id, held until stored (then let go). */
  private readonly fileData = new Map<string, { mimeType: string; bytes: number[] }>();
  /** Photo inserts still in flight (read → store → place), owned by Tesseract's code. */
  private readonly inserts = new Set<Promise<unknown>>();
  /** The newest scene. Starts as the scene the editor loaded (review r2 F1). */
  private elements: readonly unknown[];
  /** `sceneKey` of the newest scene. */
  private lastKey: string;
  /** Excalidraw has handed over its first scene: its live scene may be read from now on. */
  private ready = false;
  /** The editor is gone: this saver is a left editor's owner. */
  private detached = false;
  private disposed = false;

  constructor(deps: DrawingSaveDeps, storedFileIds: Iterable<string> = [], initialElements: readonly unknown[] = []) {
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
    this.storedFiles = new Set(storedFileIds);
    this.elements = [...initialElements];
    this.lastKey = sceneKey(this.elements);
  }

  /** Excalidraw's `onChange(elements, appState, files)`. */
  change(elements: readonly unknown[], files?: DrawingFilesMap | null): void {
    if (this.disposed) return;
    this.ready = true;
    this.absorb(elements, files);
  }

  /** A photo Tesseract stored is in the scene (or about to be): never send it. */
  markStored(fileId: string): void {
    this.storedFiles.add(fileId);
    this.fileData.delete(fileId);
    this.failedFiles.delete(fileId);
  }

  /** A photo insert (read → store → place) in flight: a flush waits for it. */
  track(insert: Promise<unknown>): void {
    const settled = insert.then(
      () => undefined,
      () => undefined,
    );
    this.inserts.add(settled);
    void settled.then(() => this.inserts.delete(settled));
  }

  /**
   * Put an element in the scene from outside Excalidraw: a photo whose insert finished after the
   * editor went away (the left editor's owner places it).
   */
  place(element: Element): void {
    this.elements = [...this.elements, element];
    this.lastKey = sceneKey(this.elements);
    this.rev += 1;
    this.pending = { elements: this.elements, rev: this.rev };
    // No editor to set the 600 ms timer: save it now (a flush in progress picks it up too).
    if (this.disposed) this.sendPending();
  }

  /**
   * Replace the scene from outside Excalidraw: a drawing image dropped on the editor (fix round
   * 5, review r4 N3) whose load finished after the editor went away. Like Excalidraw's own load
   * of such a file, it replaces the scene; its own photos, if any, are held and sent like any
   * file Excalidraw brought in.
   */
  replaceScene(elements: readonly unknown[], files?: DrawingFilesMap | null): void {
    if (files) this.holdFiles(files);
    this.elements = [...elements];
    this.lastKey = sceneKey(this.elements);
    this.rev += 1;
    this.pending = { elements: this.elements, rev: this.rev };
    if (this.disposed) {
      this.sendPending();
      this.sendPhotos();
    }
  }

  /** The editor went away; this saver now belongs to `drawingOwners`. */
  detach(): void {
    this.detached = true;
    this.dispose();
  }

  get isDetached(): boolean {
    return this.detached;
  }

  /** The newest scene's revision (bumped by every real change; 0 = as loaded). */
  revision(): number {
    return this.rev;
  }

  /** Something drawn, a photo sent or failed, or a photo being added, not yet stored. */
  hasUnsaved(): boolean {
    return (
      this.pending !== null ||
      this.contentError !== null ||
      this.sendingFiles.size > 0 ||
      this.liveFailed().length > 0 ||
      this.inserts.size > 0
    );
  }

  /** How many photo inserts are still in flight. */
  insertsInFlight(): number {
    return this.inserts.size;
  }

  /**
   * Save now and wait: the pending scene, every photo not stored, and every photo still being
   * added. Resolves once all the live scene needs is stored; rejects with why not.
   */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    // One monotonic deadline for the whole wait (review r2 F17); scene changes arriving while it
    // saves are counted apart from it. The scene is always sent before any wait for a photo
    // (review r3 G4), and that wait is bounded by what's left of the deadline.
    const deadline = this.now() + (this.deps.insertWaitMs ?? INSERT_WAIT_MS);
    let unstable = 0;
    let retried = false;
    for (;;) {
      this.syncLive();
      const rev = this.rev;
      this.sendPending();
      // A photo that failed is sent again once per flush (the first round), never in a loop.
      this.sendPhotos(!retried);
      retried = true;
      await Promise.all([this.queue, ...this.sendingFiles.values()]);
      this.syncLive();
      if (this.contentError !== null || this.liveFailed().length > 0) break;
      if (this.rev !== rev || this.pending !== null) {
        if (++unstable > MAX_UNSTABLE_ROUNDS) break;
        continue;
      }
      if (this.sendingFiles.size > 0) continue;
      if (this.inserts.size > 0) {
        const left = deadline - this.now();
        if (left <= 0) break;
        await this.waitForInserts(left);
        continue;
      }
      break;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    const problems: string[] = [];
    if (this.contentError !== null) problems.push(this.contentError);
    for (const id of this.liveFailed()) problems.push(`a photo: ${this.failedFiles.get(id) ?? "not saved"}`);
    if (problems.length > 0) throw new Error(problems.join("; "));
    if (this.inserts.size > 0) throw new Error("a photo is still being added to the drawing");
    if (this.pending !== null || this.sendingFiles.size > 0) throw new Error("the drawing kept changing while it saved");
  }

  /** Stop the timer and ignore further changes from the editor (the editor is going; `flush`
   *  keeps what's pending). */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  // --- internals ---------------------------------------------------------------------------

  /** Until every insert in flight has settled, or `ms` have passed. */
  private waitForInserts(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (this.deps.sleep) void this.deps.sleep(ms).then(resolve);
      else timer = setTimeout(resolve, ms);
      void Promise.all([...this.inserts]).then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Take in a scene (from onChange, or read live by a flush). */
  private absorb(elements: readonly unknown[] | null, files?: DrawingFilesMap | null): void {
    if (files) this.holdFiles(files);
    if (elements) {
      // Fix round 1 (review P1-2): Excalidraw also calls onChange for a pan, a selection or a
      // switch to view mode. Only a different scene is a change, or a close's drain to a stable
      // revision would never settle.
      const key = sceneKey(elements);
      if (key !== this.lastKey) {
        this.lastKey = key;
        this.elements = [...elements];
        this.rev += 1;
        this.pending = { elements: this.elements, rev: this.rev };
        clearTimeout(this.timer);
        if (!this.disposed) this.timer = setTimeout(() => this.sendPending(), this.deps.delayMs ?? DRAWING_SAVE_DELAY_MS);
      }
    }
    this.sendPhotos();
  }

  /** Keep the bytes of photos Excalidraw brought in that aren't stored (review r2 F4). */
  private holdFiles(files: DrawingFilesMap): void {
    for (const [fileId, f] of Object.entries(files)) {
      if (this.storedFiles.has(fileId) || this.sendingFiles.has(fileId) || this.fileData.has(fileId) || !f?.dataURL) continue;
      try {
        const decoded = dataUrlToBytes(f.dataURL);
        this.fileData.set(fileId, { mimeType: f.mimeType || decoded.mimeType, bytes: Array.from(decoded.bytes) });
      } catch {
        // Not a data URL we can read; Excalidraw's next hand-over may be.
      }
    }
  }

  /** Read the editor's live scene, once it is ready (review r2 F1). */
  private syncLive(): void {
    const live = this.deps.live?.();
    let elements: readonly unknown[] | null = null;
    if (live && this.ready && !this.detached && live.elements) {
      // Never take an empty element array over a scene: Excalidraw keeps erased elements
      // (marked `isDeleted`), so an empty array means a torn-down editor.
      if (live.elements.length > 0 || this.elements.length === 0) elements = live.elements;
    }
    this.absorb(elements, live?.files ?? null);
  }

  /** Photos of live image elements whose last send failed. */
  private liveFailed(): string[] {
    const live = new Set<string>();
    for (const el of this.elements) {
      const e = el as Element | null;
      if (e && e.type === "image" && !e.isDeleted && typeof e.fileId === "string") live.add(e.fileId);
    }
    return [...this.failedFiles.keys()].filter((id) => live.has(id));
  }

  private sendPending(): void {
    const snap = this.pending;
    if (!snap) return;
    this.pending = null;
    this.sentRev = snap.rev;
    const content = JSON.stringify(snap.elements);
    this.queue = this.queue.then(() =>
      this.deps.saveContent(content).then(
        () => {
          // Landed: only an older failure is cleared, never a newer one's.
          if (snap.rev >= this.sentRev) this.contentError = null;
          this.deps.onSaved?.();
        },
        (e: unknown) => {
          if (snap.rev === this.sentRev) {
            this.contentError = `the drawing wasn't saved: ${message(e)}`;
            // Re-arm only when nothing newer was drawn or queued since.
            if (this.pending === null && snap.rev === this.rev) this.pending = snap;
          }
          this.deps.onError?.("drawing", e);
        },
      ),
    );
  }

  /**
   * Send every photo the scene refers to (live or erased: Undo can bring an erased one back)
   * that isn't stored and whose bytes are held. A failed send stays held and is tried again by
   * the next flush (once per flush); only a live image's failure fails a flush.
   */
  private sendPhotos(retryFailed = false): void {
    for (const fileId of referencedFileIds(this.elements)) {
      if (this.storedFiles.has(fileId) || this.sendingFiles.has(fileId)) continue;
      if (this.failedFiles.has(fileId) && !retryFailed) continue;
      const data = this.fileData.get(fileId);
      if (!data) continue;
      this.failedFiles.delete(fileId);
      const send = this.deps.saveFile(fileId, data.mimeType, data.bytes).then(
        () => {
          this.storedFiles.add(fileId);
          this.sendingFiles.delete(fileId);
          this.fileData.delete(fileId); // review r3 G10: no bytes kept once stored
          this.deps.onSaved?.();
        },
        (e: unknown) => {
          this.sendingFiles.delete(fileId);
          this.failedFiles.set(fileId, message(e));
          this.deps.onError?.("photo", e);
        },
      );
      this.sendingFiles.set(fileId, send);
    }
  }
}

/** A failed drawing save, named for v0.36's quit question. */
export function drawingSaveError(title: string, e: unknown): Error {
  return new Error(`the drawing "${title}" wasn't saved (${message(e).replace(/^the drawing wasn't saved: /, "")})`);
}

/**
 * The Drawing editor's close flusher (Part 4): saves what it holds and rejects when that isn't
 * stored, naming the drawing, so v0.36's quit question says which one. `saver` is null until the
 * drawing has loaded (nothing to save yet).
 */
export function drawingCloseFlusher(
  saver: () => DrawingSaver | null,
  title: () => string,
): (mode: CloseMode) => Promise<void> {
  return async () => {
    const s = saver();
    if (!s) return;
    try {
      await s.flush();
    } catch (e) {
      throw drawingSaveError(title(), e);
    }
  };
}
