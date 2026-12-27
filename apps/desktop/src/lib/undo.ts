// v0.16: a session-scoped undo stack.
//
// D7: a module-level singleton rather than React context or a store — an entry
// pushed by `Board` has to survive `Board` unmounting when you navigate away, and
// this app deliberately has no central store (no Zustand/Redux/Context). The stack
// is in-memory only: it dies with the process. Anything that needs to survive a
// restart is already covered by Trash (ADR-0014, 15-day window).

/** Mirrors App.tsx's `Route` union. Kept structural to avoid an import cycle. */
export type UndoRoute = string;

export interface UndoEntry {
  /// D4: which view the action happened in. Ctrl+Z only pops a matching entry —
  /// undoing a Board card move while looking at the Notes list would be invisible.
  route: UndoRoute;
  /// Shown in the confirmation toast, e.g. "Move" → "Undid: Move".
  label: string;
  /// The Object this entry acts on, when there is exactly one. Lets `forgetObject`
  /// drop entries whose target has been hard-purged (their inverse would fail).
  objectId?: string;
  /// Reverses the action. Runs the inverse Tauri command AND (when the pushing
  /// screen is still mounted) restores its local state via the captured setters.
  undo: () => void | Promise<void>;
}

/** Deep enough to cover a run of mistakes, shallow enough to stay honest about
 *  being session-scoped. Oldest entries fall off the bottom. */
const MAX_DEPTH = 50;

const stack: UndoEntry[] = [];

export function pushUndo(entry: UndoEntry): void {
  stack.push(entry);
  if (stack.length > MAX_DEPTH) stack.shift();
}

/** The top entry if it belongs to `route` — used to label the UI without popping. */
export function peekUndo(route: UndoRoute): UndoEntry | null {
  const top = stack[stack.length - 1];
  return top && top.route === route ? top : null;
}

/**
 * Pop and run the top entry, if it belongs to `route`. Returns its label on
 * success, `null` when there was nothing to undo here.
 *
 * A failing `undo()` still consumes the entry: leaving it on the stack would mean
 * the next Ctrl+Z retries the same broken inverse forever instead of reaching the
 * one below it.
 */
export async function popUndo(route: UndoRoute): Promise<string | null> {
  const top = stack[stack.length - 1];
  if (!top || top.route !== route) return null;
  stack.pop();
  await top.undo();
  return top.label;
}

/** v0.44: take this entry off the stack, for a toast that offers its own Undo. False when Ctrl+Z got
 *  there first. */
export function dropUndo(entry: UndoEntry): boolean {
  const i = stack.indexOf(entry);
  if (i < 0) return false;
  stack.splice(i, 1);
  return true;
}

export function undoDepth(): number {
  return stack.length;
}

/** Test seam / vault switch — a new Vault's ids make old inverses meaningless. */
export function clearUndo(): void {
  stack.length = 0;
}

/**
 * Drop every entry referencing `objectId`. Called after a hard purge: `restore_object`
 * on a purged id would fail, and undoing a *move* of a purged object is meaningless.
 */
export function forgetObject(objectId: string): void {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].objectId === objectId) stack.splice(i, 1);
  }
}
