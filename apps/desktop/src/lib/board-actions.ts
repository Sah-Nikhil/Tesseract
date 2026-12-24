// v0.16: a bridge so the global shortcut dispatcher in App.tsx can reach actions
// that only make sense with the Board's viewport (a spawn point in world
// coordinates, and the auto-file-into-a-box hit test from v0.15.3).
//
// Same reasoning as `undo.ts`: a module-level singleton rather than context or a
// store. Board registers on mount and clears on unmount, so `boardActions()` is
// non-null exactly when the Board is the live screen — which is also precisely
// when these actions are meaningful.

import type { AddedFiles } from "./addToInbox";
import type { PasteResult } from "./inbox-paste";

export interface BoardActions {
  newNote: () => void | Promise<void>;
  newDrawing: () => void | Promise<void>;
  newBox: () => void;
  newBookmark: () => void;
  /// v0.42.1: what the create bar may offer here, and where it says things will land.
  offers: () => { place: string; canvas: boolean; box: boolean };
  /// The create bar has already asked for the files, the link or the name.
  addFiles: (paths: string[]) => Promise<AddedFiles>;
  addBookmark: (url: string) => Promise<void>;
  addCanvas: (name: string) => Promise<void>;
  addBox: (name: string) => Promise<void>;
  /// Board's paste path: spawns at the viewport centre and auto-files into a box
  /// under that point. Returns `null` when the clipboard held nothing usable.
  pasteAt: (data: DataTransfer) => Promise<PasteResult | null>;
}

let current: BoardActions | null = null;

/** Returns an unregister fn — call it from the registering effect's cleanup. */
export function registerBoardActions(actions: BoardActions): () => void {
  current = actions;
  return () => {
    // Guard against a remount having already installed a newer set (StrictMode's
    // double-invoke would otherwise null out the live one).
    if (current === actions) current = null;
  };
}

export function boardActions(): BoardActions | null {
  return current;
}
