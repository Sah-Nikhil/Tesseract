// v0.36 (plan decision 2026-11-19): when the open note reloads with the phone's text, the
// changed text glows for a moment.
//
// The look and timing follow T3 Code's quoted-text (citation) highlight — source:
// github.com/pingdotgg/t3code, `apps/web/src/components/chat/AssistantCitationSource.tsx`
// and `apps/web/src/index.css` (the user asked for the same highlight, 2026-11-19). It uses the
// CSS Custom Highlight API: a `Highlight` over a DOM `Range`, painted by `::highlight(...)`
// in `editor.css`, so nothing is wrapped in the editor's DOM and neither the ProseMirror
// document nor its undo history is touched. The highlight's strength is a registered custom
// property (`@property`) animated on the editor root with the Web Animations API.

import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

/** The `CSS.highlights` name; `editor.css` styles `::highlight(tesseract-phone-edit)`. */
export const PHONE_GLOW_HIGHLIGHT = "tesseract-phone-edit";
/** Animated on the editor root; registered with `@property` in `editor.css`. */
export const PHONE_GLOW_PROPERTY = "--tesseract-phone-edit-highlight-opacity";

// T3 Code's constants.
export const GLOW_PULSE_MS = 650;
export const GLOW_HOLD_MS = 1575;
export const GLOW_FADE_MS = 450;
export const GLOW_PEAK = 0.45;
export const GLOW_TOTAL_MS = 1.5 * GLOW_PULSE_MS + GLOW_HOLD_MS + GLOW_FADE_MS;

export interface GlowStep {
  offset: number;
  opacity: number;
}

/** Two pulses, a hold, a fade; with reduced motion, no pulse: on, hold, fade. */
export function glowSteps(reducedMotion: boolean): GlowStep[] {
  const at = (ms: number) => ms / GLOW_TOTAL_MS;
  if (reducedMotion) {
    return [
      { offset: 0, opacity: GLOW_PEAK },
      { offset: at(GLOW_TOTAL_MS - GLOW_FADE_MS), opacity: GLOW_PEAK },
      { offset: 1, opacity: 0 },
    ];
  }
  return [
    { offset: 0, opacity: 0 },
    { offset: at(GLOW_PULSE_MS * 0.5), opacity: GLOW_PEAK },
    { offset: at(GLOW_PULSE_MS), opacity: 0 },
    { offset: at(GLOW_PULSE_MS * 1.5), opacity: GLOW_PEAK },
    { offset: at(GLOW_TOTAL_MS - GLOW_FADE_MS), opacity: GLOW_PEAK },
    { offset: 1, opacity: 0 },
  ];
}

/**
 * The span of the new document that differs from the old one (common prefix and suffix
 * trimmed, ProseMirror's own `findDiffStart`/`findDiffEnd`). `null` when nothing differs.
 * A pure deletion (an empty span) widens to the text block it happened in; a span that
 * can't be worked out is the whole new document.
 */
export function changedRange(oldDoc: PMNode, newDoc: PMNode): { from: number; to: number } | null {
  const start = oldDoc.content.findDiffStart(newDoc.content);
  if (start == null) return null;
  const end = oldDoc.content.findDiffEnd(newDoc.content);
  const size = newDoc.content.size;
  if (!end) return { from: 0, to: size };
  let from = Math.min(start, size);
  let to = Math.max(Math.min(end.b, size), from);
  if (to === from) {
    const $pos = newDoc.resolve(from);
    if ($pos.parent.isTextblock && $pos.parent.content.size > 0) {
      from = $pos.start();
      to = $pos.end();
    } else {
      return null; // nothing left to glow
    }
  }
  return { from, to };
}

/**
 * Glow `range` in the editor for `GLOW_TOTAL_MS`, then clear it. Cleared early when the
 * user types or clicks in the note. Returns a function that clears it now. Does nothing
 * where the Custom Highlight API isn't available (WebView2 has it).
 */
export function showPhoneGlow(
  view: EditorView,
  range: { from: number; to: number },
  reducedMotion: boolean,
): () => void {
  const highlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const HighlightCtor = (globalThis as { Highlight?: new (...r: AbstractRange[]) => unknown }).Highlight;
  if (!highlights || !HighlightCtor || typeof view.dom.animate !== "function") return () => {};
  // A `StaticRange` (re-check 2, R8): a live `Range` follows DOM mutations, so a redraw of the
  // active line (LivePreview's focus/blur decorations) could move or collapse the painted
  // span. A static one keeps its endpoints; if ProseMirror replaces those nodes, it just
  // stops painting.
  let dom: StaticRange;
  try {
    const start = view.domAtPos(range.from);
    const end = view.domAtPos(range.to);
    dom = new StaticRange({
      startContainer: start.node,
      startOffset: start.offset,
      endContainer: end.node,
      endOffset: end.offset,
    });
  } catch {
    return () => {};
  }
  highlights.set(PHONE_GLOW_HIGHLIGHT, new HighlightCtor(dom));
  const animation = view.dom.animate(
    glowSteps(reducedMotion).map((s) => ({ offset: s.offset, [PHONE_GLOW_PROPERTY]: String(s.opacity) })),
    { duration: GLOW_TOTAL_MS, easing: "ease-in-out" },
  );
  let done = false;
  const clear = () => {
    if (done) return;
    done = true;
    view.dom.removeEventListener("keydown", clear);
    view.dom.removeEventListener("mousedown", clear);
    animation.cancel();
    highlights.delete(PHONE_GLOW_HIGHLIGHT);
  };
  animation.addEventListener("finish", clear);
  view.dom.addEventListener("keydown", clear);
  view.dom.addEventListener("mousedown", clear);
  return clear;
}
