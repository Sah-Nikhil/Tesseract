// v0.39 fix round 1 (review P1-1, P1-3): a drawing's saves outlive its editor.
//
// Back waits for the editor's saves before it leaves. Every other way an editor goes away
// (another drawing opened over it, a route reset, "Leave anyway" after a failed save) hands its
// saver to this registry instead of dropping it. A handed-over saver:
// - keeps its scene and photo bytes until Rust has stored them;
// - joins the close flush (`registerCloseFlush`), so a quit retries it and, while it still
//   fails, asks instead of finishing — a rejected write is never counted as done;
// - keeps the drawing closed ("Still saving this drawing…"): opening the same drawing again waits
//   for it (`settleDrawingOwners`), so the editor never loads a scene an older save is about to
//   replace, and can't save that older scene over the newer one.
// When its saves land it lets go and draws the picture (`afterSaved`), as a normal leave does.
//
// The same idea as the notes' `holdNoteWhile` / `lib/unsaved.ts`, for a scene that has no text
// to rescue.

import { registerCloseFlush } from "./closeFlush";
import { drawingSaveError, type DrawingSaver } from "./drawingSave";

interface Owner {
  saver: DrawingSaver;
  unregister: () => void;
  afterSaved: () => void;
  /** The flush running now, if any (one at a time per owner). */
  running: Promise<void> | null;
}

const owners = new Map<string, Set<Owner>>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version++;
  for (const l of listeners) l();
}

/** One flush of `o` at a time; resolves when stored (and lets go), rejects while it fails. */
function flushOwner(drawingId: string, o: Owner): Promise<void> {
  if (o.running) return o.running;
  const run = o.saver.flush().then(
    () => {
      o.running = null;
      const set = owners.get(drawingId);
      if (set?.delete(o)) {
        if (set.size === 0) owners.delete(drawingId);
        o.unregister();
        changed();
        o.afterSaved();
      }
    },
    (e: unknown) => {
      o.running = null;
      throw e;
    },
  );
  o.running = run;
  return run;
}

/**
 * Take over a leaving editor's saver: it saves (and retries on every close and every reopen)
 * until Rust has everything, then `afterSaved` runs. A saver with nothing unsaved runs
 * `afterSaved` at once.
 */
export function adoptDrawingSaver(
  drawingId: string,
  saver: DrawingSaver,
  title: () => string,
  afterSaved: () => void,
): void {
  // From now on the saver finishes what the editor left, imports included (review r2 F2/F3).
  saver.detach();
  const o: Owner = { saver, unregister: () => undefined, afterSaved, running: null };
  let set = owners.get(drawingId);
  if (!set) {
    set = new Set();
    owners.set(drawingId, set);
  }
  set.add(o);
  // A close retries it through the same owner, so a success there lets go too.
  o.unregister = registerCloseFlush(async () => {
    try {
      await flushOwner(drawingId, o);
    } catch (e) {
      throw drawingSaveError(title(), e);
    }
  });
  changed();
  flushOwner(drawingId, o).catch((e: unknown) => {
    console.warn(`[tesseract] drawing ${drawingId} still unsaved after leaving`, e);
  });
}

/** Is a left editor of this drawing still saving? */
export function isDrawingHeld(drawingId: string): boolean {
  return (owners.get(drawingId)?.size ?? 0) > 0;
}

/**
 * Wait until every left editor of this drawing has stored its saves, retrying each once now.
 * Rejects with the first failure (the owners stay, for the next try or the quit question).
 */
export async function settleDrawingOwners(drawingId: string): Promise<void> {
  for (let round = 0; round < 20; round++) {
    const set = owners.get(drawingId);
    if (!set || set.size === 0) return;
    await Promise.all([...set].map((o) => flushOwner(drawingId, o)));
  }
}

/** For `useSyncExternalStore`: changes whenever an owner is taken or let go. */
export function subscribeDrawingOwners(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
export function drawingOwnersVersion(): number {
  return version;
}

/** For tests: how many left editors are still saving. */
export function drawingOwnerCount(): number {
  let n = 0;
  for (const s of owners.values()) n += s.size;
  return n;
}
