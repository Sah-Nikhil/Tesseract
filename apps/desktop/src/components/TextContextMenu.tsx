import { useCallback, useEffect, useState } from "react";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useMenuFit } from "../lib/menuPosition";
import "../ctx-menu.css";

/**
 * v0.20: the app's own right-click menu for anything you can type in — text inputs,
 * textareas, and the Tiptap note editor's contenteditable.
 *
 * It exists because `lib/native-menu.ts` suppresses the WebView's menu app-wide, and
 * that menu was the only way to cut/copy/paste with the mouse. Mounted once, globally,
 * in `App.tsx`: a text field is not a component we own — inputs are scattered across
 * every screen and several of them are shadcn primitives — so a per-field wrapper
 * would have to be threaded through all of them and would still miss the next one.
 *
 * **What it deliberately does not have is spellcheck suggestions.** No web API exposes
 * Chromium's suggestion list to JS; only the native menu has them. Misspellings still
 * get the red underline, there is just no way to offer a correction without bundling a
 * dictionary and doing our own checking (see `docs/records/KNOWN_ISSUES.md` § v0.20).
 *
 * Hand-rolled rather than Radix for the same reason `CardContextMenu` is: it opens at
 * pointer coordinates against a target we found ourselves, not against a trigger
 * element we render.
 */

type EditableEl = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

type MenuState = {
  x: number;
  y: number;
  el: EditableEl;
  /** Empty when nothing is selected — Cut and Copy are hidden, not greyed. */
  selection: string;
  /** Text on the system clipboard, or null. Null hides Paste entirely. */
  clipboard: string | null;
  /** A read-only or disabled field gets Copy and Select all, nothing that writes. */
  writable: boolean;
};

/** `<input>` types you can actually type text into. `type` is missing → "text". */
const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

function editableTargetOf(target: EventTarget | null): EditableEl | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>(
    "input, textarea, [contenteditable=''], [contenteditable='true']",
  );
  if (!el) return null;
  if (el instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has(el.type || "text")) return null;
  return el;
}

function selectionIn(el: EditableEl): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const { selectionStart: s, selectionEnd: e } = el;
    return s != null && e != null && e > s ? el.value.slice(s, e) : "";
  }
  return window.getSelection()?.toString() ?? "";
}

function isWritable(el: EditableEl): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return !el.readOnly && !el.disabled;
  }
  return el.isContentEditable;
}

export default function TextContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const close = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const el = editableTargetOf(e.target);
      if (!el) return;
      // `native-menu.ts` already cancels the default, but this listener must not
      // depend on load order to be correct.
      e.preventDefault();
      const selection = selectionIn(el);
      const writable = isWritable(el);
      const x = e.clientX;
      const y = e.clientY;
      // Reading the clipboard is what makes "Paste only when there's something to
      // paste" possible at all, and it is async — so the menu opens a tick late.
      // Nothing else in the app depends on that tick.
      void (async () => {
        let clipboard: string | null = null;
        if (writable) {
          try {
            clipboard = (await readText()) || null;
          } catch {
            // No clipboard plugin (a plain `vite dev` outside Tauri), or the
            // clipboard holds something that isn't text. Either way: no Paste.
            clipboard = null;
          }
        }
        setMenu({ x, y, el, selection, clipboard, writable });
      })();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Dismissal. `pointerdown` on the menu itself is stopped below, so this only ever
  // sees clicks elsewhere. Scroll and resize close it because it is fixed-positioned
  // against a point that stops being meaningful the moment the page moves.
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, close]);

  // v0.20.1: same viewport-flip as the canvas card menu. Called before the early
  // return below because it holds hooks — with the menu closed there is no element
  // to measure, so it is inert until one is rendered.
  const { ref, style } = useMenuFit(menu?.x ?? 0, menu?.y ?? 0);

  if (!menu) return null;

  // `execCommand` for every mutation, deliberately: it is the only way to edit a
  // native input AND a ProseMirror document through one code path. The edits it makes
  // dispatch real `input`/`beforeinput` events, so React's controlled inputs update
  // and Tiptap's transaction pipeline sees the change — assigning `.value` or poking
  // the DOM directly would be invisible to both. It is deprecated and has no
  // replacement for this job.
  const run = (f: () => void | Promise<void>) => () => {
    void Promise.resolve(f()).finally(close);
  };

  const copy = () => writeText(menu.selection);
  const cut = async () => {
    await writeText(menu.selection);
    document.execCommand("delete");
  };
  const paste = () => {
    if (menu.clipboard) document.execCommand("insertText", false, menu.clipboard);
  };
  const selectAll = () => {
    if (menu.el instanceof HTMLInputElement || menu.el instanceof HTMLTextAreaElement) {
      menu.el.select();
    } else {
      document.execCommand("selectAll");
    }
  };

  return (
    <div
      ref={ref}
      className="ctx-menu"
      style={style}
      // preventDefault, not just stopPropagation: a pointerdown inside the menu would
      // otherwise blur the field and collapse the selection the menu is about to act
      // on, so Cut and Copy would silently operate on nothing.
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {menu.selection && menu.writable && <button onClick={run(cut)}>Cut</button>}
      {menu.selection && <button onClick={run(copy)}>Copy</button>}
      {menu.clipboard && <button onClick={run(paste)}>Paste</button>}
      <button onClick={run(selectAll)}>Select all</button>
    </div>
  );
}
