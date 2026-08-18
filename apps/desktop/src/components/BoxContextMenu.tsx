import type { Collection } from "@tesseract/shared";
import { useMenuFit } from "../lib/menuPosition";
import "../ctx-menu.css";

/**
 * v0.24.9: the Collection box's right-click menu.
 *
 * Before this, right-clicking a box opened the Rename dialog outright — the box was
 * the one thing on the canvas whose menu *was* a single action. Rename moves in here
 * unchanged and keeps its position at the top, so the gesture that used to rename in
 * one step now renames in two clicks rather than moving somewhere else entirely.
 *
 * Hand-rolled and pointer-positioned for the same reason `CardContextMenu` is: the
 * surface does its own hit-testing, and wrapping a pannable canvas in a Radix
 * `ContextMenuTrigger` fights that (KNOWN_ISSUES § UI overhaul). It therefore also
 * inherits the two rules that come with that choice — `useMenuFit` so it flips rather
 * than running off the window edge, and `preventDefault` at the call site, because
 * `suppressNativeContextMenu` listens in the bubble phase (apps/desktop/CLAUDE.md).
 *
 * Deliberately no Delete: merging and deleting a Collection live in the Folders
 * screen, which is where the member count and the merge target are visible. Deleting
 * a box from a canvas that shows neither is the more dangerous half of the same
 * action with less of the information.
 */

export type BoxMenuState = { x: number; y: number; collection: Collection };

export default function BoxContextMenu({
  menu,
  onClose,
  onRename,
  onRelayout,
  onToggleLock,
}: {
  menu: BoxMenuState;
  onClose: () => void;
  onRename: (c: Collection) => void;
  onRelayout: (c: Collection) => void;
  onToggleLock: (c: Collection) => void;
}) {
  const c = menu.collection;
  const locked = c.layoutLocked === true;
  const run = (f: (c: Collection) => void) => () => {
    f(c);
    onClose();
  };
  const { ref, style } = useMenuFit(menu.x, menu.y);

  return (
    <div ref={ref} className="ctx-menu" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <button onClick={run(onRename)}>Rename</button>

      {/* The manual layout pass. Worth offering even on an unlocked box: layout runs
          on membership changes, so a box whose cards changed height — or one carried
          over from an older build — sits wrong until something touches it, and this
          is the something. On a locked box it runs anyway, which is the only way back
          from an arrangement you froze and then stopped liking. */}
      <button onClick={run(onRelayout)}>Tidy up now</button>

      {/* Not "Pin": CONTEXT.md reserves Pinning for Objects and for claims Sync must
          respect (Quick Open's entry says so outright). This one talks to the layout
          engine, so it says what it actually does. The parenthetical is the house
          pattern for an explanation beside a control rather than inside its label —
          the Inspector's Pin row does the same. */}
      <button onClick={run(onToggleLock)}>
        {locked ? "Unlock arrangement (let it tidy itself)" : "Lock arrangement (I'll arrange it)"}
      </button>
    </div>
  );
}
