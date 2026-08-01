// v0.16: clipboard → Inbox Object, shared by the Board (pastes at the viewport
// centre, then auto-files into a box under that point) and by App.tsx's global
// handler (pastes from any screen at a jittered default spot).
//
// Previously this lived inline in Board.tsx and handled images + bare URLs only —
// plain prose on the clipboard was silently dropped. It now becomes a Note, which
// is what "paste whatever I have into the Inbox" has to mean.

import { parseLinkCapture, sameLink } from "@tesseract/shared";
import type { CanvasObject } from "@tesseract/shared";
import * as api from "./api";
import { freeSpot } from "./spawn";

export type PastedKind = "image" | "bookmark" | "note";

export interface PasteResult {
  id: string;
  kind: PastedKind;
  /// Human label for the toast / undo entry, e.g. "image", "bookmark", "note".
  label: string;
  /**
   * v0.18.3: the pasted link was already on this canvas, so **nothing was
   * created** and `id` is the Object that was already there. The caller must not
   * push a delete-undo for it — that would trash a card the user has had for
   * weeks because they pressed Ctrl+V twice.
   */
  duplicate?: DuplicateInfo;
}

export interface DuplicateInfo {
  /** The paste carried a new remark, which replaced the existing one. */
  commentUpdated: boolean;
  /** What the comment was before, so that replacement can be undone. */
  previousComment: string | null;
}

/** Where a pasted Object lands. Board passes world coords under the viewport centre. */
export interface PasteSpot {
  canvasId: string;
  x: number;
  y: number;
}

/**
 * Spawn point for a create/paste that didn't come from a canvas screen — there is
 * no viewport to centre on.
 *
 * v0.18.3: this used to be `100 + Math.random()*120` on both axes, which is a
 * 120px box — with cards 240×160, "random" meant every card overlapped every
 * other one, just untidily. It became "spiral out from the canvas's top-left".
 *
 * v0.20.3: the top-left corner was the remaining half of the bug. It is where the
 * work is on a Vault's first day and nowhere near it a month later, so a note made
 * with Ctrl+N from the Notes screen landed hundreds of pixels above everything on
 * the Board — the same complaint, and the same cause, as a phone capture doing it.
 * The answer now comes from Rust (`next_spawn_spot`), which anchors under the live
 * content and avoids Collection box rects as well as cards; the phone's arrivals go
 * through that same function, so the two can't drift. Still one IPC call on a
 * keystroke the user just pressed, and still async for that reason.
 */
export async function defaultSpot(canvasId: string): Promise<PasteSpot> {
  try {
    const [x, y] = await api.nextSpawnSpot(canvasId);
    return { canvasId, x, y };
  } catch {
    // Placement is a nicety; a failed read must not block the paste itself. The
    // fallback is the pre-v0.20.3 behaviour rather than nothing — a card at the
    // canvas corner is findable, a pile of cards on one pixel is not.
    return { canvasId, ...freeSpot({ x: 100, y: 100 }, []) };
  }
}

/**
 * The Bookmark on `canvasId` pointing at the same link as `url`, if any.
 * `sameLink` (shared) decides what "same" means — see its note on why the query
 * string is not folded away.
 */
async function findLinkOnCanvas(canvasId: string, url: string): Promise<CanvasObject | null> {
  const objects = await api.listCanvasObjects(canvasId);
  return (
    objects.find((o) => o.type === "bookmark" && !!o.content && sameLink(o.content, url)) ?? null
  );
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

  // v0.18.1: shared with the phone's Capture Stream, so the same message can't
  // become a Bookmark on one device and a Note on the other. It also widens what
  // counts: the old local `/^https?:\/\/\S+$/` meant pasting "see this <url>" —
  // a link with anything around it — silently became a Note here too.
  const link = parseLinkCapture(text);
  if (link) {
    // v0.18.3: same link already on this canvas ⇒ don't make a second card.
    // Canvas-scoped, not vault-wide, on purpose: two canvases are two different
    // workspaces, and a reference link belongs on both. Read live rather than
    // from the screen's React-Query cache, so a card created a moment ago (or by
    // the phone) still counts.
    const existing = await findLinkOnCanvas(spot.canvasId, link.url);
    if (existing) {
      const previousComment = existing.extBookmark?.comment ?? null;
      // A re-paste that says something new annotates the card you already have —
      // the one thing a duplicate paste can usefully mean. A bare re-paste leaves
      // the existing comment alone rather than clearing it.
      const commentUpdated = !!link.comment && link.comment !== previousComment;
      if (commentUpdated) await api.setBookmarkComment(existing.id, link.comment);
      return {
        id: existing.id,
        kind: "bookmark",
        label: "bookmark",
        duplicate: { commentUpdated, previousComment },
      };
    }

    const o = await api.createObject({
      type: "bookmark",
      // v0.18.2: `title` stays null so the fetched og:title (v0.17.2) can fill it.
      // The pasted words are a *comment*, not a name — they go to their own field.
      title: null,
      content: link.url,
      source: "inbox",
      canvasId: spot.canvasId,
      canvasX: spot.x,
      canvasY: spot.y,
    });
    // Second call rather than a `NewObject` field: `create_object` writes the
    // `objects` row, and the comment lives in `object_ext_bookmark`. Same
    // compose-two-existing-commands shape as `useFileAsCollection`.
    if (link.comment) await api.setBookmarkComment(o.id, link.comment);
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
