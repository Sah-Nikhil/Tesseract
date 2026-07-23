// v0.16: the one global keydown dispatcher. Mounted once, in App.tsx.
//
// Screens do NOT register their own window-level keydown listeners any more —
// App.tsx's old hardcoded Ctrl+K and Notes.tsx's Ctrl+N are both folded in here so
// that a rebind in Settings actually takes effect everywhere.

import { useEffect, useRef } from "react";
import { eventToCombo, shortcutDef, type Keymap, type ShortcutAction } from "./shortcuts";

export type ShortcutHandlers = Partial<Record<ShortcutAction, () => void | Promise<void>>>;

/** True when the event landed in a text field or the note editor's contenteditable. */
function inEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  if (el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/**
 * §6: true while a Radix modal (Dialog / AlertDialog / the search popup) is open.
 * A modal is a focused decision — every shortcut is suppressed under one, not just
 * the editable-sensitive ones. Otherwise focus resting on a dialog *button* would
 * let Ctrl+1 navigate out from under a confirm prompt, leaving it orphaned.
 */
function modalOpen(): boolean {
  return !!document.querySelector('[data-radix-focus-guard], [role="dialog"][data-state="open"]');
}

export function useShortcuts(handlers: ShortcutHandlers, keymap: Keymap, enabled = true): void {
  // Handlers are rebuilt every render (they close over screen state); a ref keeps
  // the listener itself stable so it isn't torn down and re-added constantly.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const combo = eventToCombo(e);
      if (!combo) return;

      const map = keymapRef.current;
      const id = (Object.keys(map) as ShortcutAction[]).find((k) => map[k] === combo);
      if (!id) return;

      const def = shortcutDef(id);
      // `paste.inbox` is dispatched by the native `paste` event in App.tsx, never
      // from here — a keydown can't read the clipboard (D3).
      if (!def || def.fixed) return;

      if (modalOpen()) return;
      if (inEditable(e.target) && !def.allowInEditable) return;

      const fn = handlersRef.current[id];
      if (!fn) return;

      e.preventDefault();
      void fn();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
