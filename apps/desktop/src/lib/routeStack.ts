// v0.39 fix round 3 (review r2 F5): a screen's "go back" acts only on its own entry.
//
// The Drawing editor's Back waits for its saves before it leaves. By the time the wait ends,
// another route may have been pushed over it (Ctrl+Shift+N opens a new drawing), possibly in the
// same React batch, before the editor has even unmounted. An unscoped pop would then close the
// new screen. `popIfTop` compares the route object the screen was opened with to the stack's top
// *inside* the state updater, where the queued push has already been applied.

/** A stack updater that pops only when `entry` is still the top (and not the only) route. */
export function popIfTop<R>(entry: R): (stack: R[]) => R[] {
  return (stack) => (stack.length > 1 && stack[stack.length - 1] === entry ? stack.slice(0, -1) : stack);
}

/** Screens that draw a Back of their own. */
const HAS_BACK: ReadonlySet<string> = new Set(["notes", "drawing", "memo", "graph"]);

/**
 * v0.42: where "Back to Graph" leads: the stack cut down to its last Graph entry. Null when there
 * is none below, or when the screen on top has its own Back. Any depth counts, because a Custom
 * Canvas's breadcrumb rewinds and pushes: from Graph, a nested Canvas and then its parent are two
 * entries, and looking only one down lost the way back.
 */
export function backToGraph<R extends { kind: string }>(stack: R[]): R[] | null {
  const top = stack[stack.length - 1];
  if (!top || HAS_BACK.has(top.kind)) return null;
  const at = stack.map((r) => r.kind).lastIndexOf("graph");
  return at === -1 ? null : stack.slice(0, at + 1);
}
