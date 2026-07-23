// v0.16: clipboard → Inbox Object, shared by the Board (pastes at the viewport
// centre, then auto-files into a box under that point) and by App.tsx's global
// handler (pastes from any screen at a jittered default spot).
//
// Previously this lived inline in Board.tsx and handled images + bare URLs only —
// plain prose on the clipboard was silently dropped. It now becomes a Note, which
// is what "paste whatever I have into the Inbox" has to mean.

import type { CanvasObject } from "@tesseract/shared";
import * as api from "./api";

export type PastedKind = "image" | "bookmark" | "note";

export interface PasteResult {
  id: string;
  kind: PastedKind;
  /// Human label for the toast / undo entry, e.g. "image", "bookmark", "note".
  label: string;
}

/** Where a pasted Object lands. Board passes world coords under the viewport centre. */
export interface PasteSpot {
  canvasId: string;
  x: number;
  y: number;
}

/**
 * Default spawn point for a paste that didn't come from the Board — there is no
 * viewport to centre on. Small random offset so repeated pastes don't stack
 * pixel-perfectly (same idiom as Notes.tsx's `newNote`).
 */
export function defaultSpot(canvasId: string): PasteSpot {
  return { canvasId, x: 100 + Math.random() * 120, y: 100 + Math.random() * 120 };
}

/** A tiptap doc holding one paragraph of the pasted text. */
function textDoc(text: string): string {
  return JSON.stringify({
    type: "doc",
    content: text
      .split(/\r?\n/)
      .map((line) =>
        line.length
          ? { type: "paragraph", content: [{ type: "text", text: line }] }
          : { type: "paragraph" },
      ),
  });
}

const URL_RE = /^https?:\/\/\S+$/;

/**
 * Create an Object in the Inbox from clipboard contents. Returns `null` when the
 * clipboard held nothing we can represent (so the caller can leave the native
 * paste alone). Does NOT call `preventDefault` or refresh any query — the caller
 * owns both, because the Board and the global handler want different behavior.
 */
export async function pasteToInbox(
  data: DataTransfer | null,
  spot: PasteSpot,
): Promise<PasteResult | null> {
  if (!data) return null;

  // Images first: a screenshot paste also carries a junk text/plain entry on some
  // sources, so checking text first would misclassify it.
  for (const item of data.items) {
    if (!item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    const co: CanvasObject = await api.createCanvasObject(
      {
        type: "image",
        title: null,
        content: null,
        source: "inbox",
        canvasId: spot.canvasId,
        canvasX: spot.x,
        canvasY: spot.y,
      },
      bytes,
      file.type,
    );
    return { id: co.id, kind: "image", label: "image" };
  }

  const text = data.getData("text/plain").trim();
  if (!text) return null;

  if (URL_RE.test(text)) {
    const o = await api.createObject({
      type: "bookmark",
      title: null,
      content: text,
      source: "inbox",
      canvasId: spot.canvasId,
      canvasX: spot.x,
      canvasY: spot.y,
    });
    return { id: o.id, kind: "bookmark", label: "bookmark" };
  }

  // Anything else becomes a Note — the case that used to be silently dropped.
  const o = await api.createObject({
    type: "note",
    title: null,
    content: textDoc(text),
    source: "inbox",
    canvasId: spot.canvasId,
    canvasX: spot.x,
    canvasY: spot.y,
  });
  return { id: o.id, kind: "note", label: "note" };
}
