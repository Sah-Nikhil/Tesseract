// v0.45.1: what the Undo bar shows. One at a time: deleting another item starts the bar again for that
// one, and the earlier delete stands.

export interface Undoable {
  id: string;
  title: string;
}

/** How long Undo stays, and when a sync may tell the desktop: a little later, so the two never meet. */
export const UNDO_MS = 5_000;
export const SEND_AFTER_MS = UNDO_MS + 1_500;

let shown: Undoable | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: Undoable | null): void {
  if (timer) clearTimeout(timer);
  timer = null;
  shown = next;
  listeners.forEach((listener) => listener());
}

export function undoable(): Undoable | null {
  return shown;
}

export function offerUndo(item: Undoable): void {
  set(item);
  timer = setTimeout(() => set(null), UNDO_MS);
}

export function closeUndo(): void {
  if (shown) set(null);
}

export function subscribeUndo(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const returning = new Map<string, Set<() => void>>();

/** A card that slid away may still be drawn when Undo comes quickly, in more than one of the Vault's views.
 *  Each asks here to be told to slide back. */
export function onCardBack(id: string, slideBack: () => void): () => void {
  const cards = returning.get(id) ?? new Set();
  returning.set(id, cards.add(slideBack));
  return () => {
    cards.delete(slideBack);
    if (cards.size === 0 && returning.get(id) === cards) returning.delete(id);
  };
}

export function cardIsBack(id: string): void {
  returning.get(id)?.forEach((slideBack) => slideBack());
}
