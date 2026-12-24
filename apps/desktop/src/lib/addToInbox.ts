// v0.42.1: making things on the Inbox from a screen that isn't showing it. The Inbox itself places
// a new card at the middle of its view (`Board.tsx`); from anywhere else Rust picks a free spot
// under the existing cards, as it does for Ctrl+N and paste (`defaultSpot`).

import * as api from "./api";
import { defaultSpot } from "./inbox-paste";
import { BOX_H, BOX_W, CARD_H, CARD_W, freeBoxSpot, type Point } from "./spawn";

export type FileKind = "image" | "pdf";

/** What the file picker offers for each kind. */
export const FILE_FILTERS: Record<FileKind, { name: string; extensions: string[] }[]> = {
  image: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"] }],
  pdf: [{ name: "PDF", extensions: ["pdf"] }],
};

export interface AddedFiles {
  ids: string[];
  failed: { path: string; error: string }[];
}

/**
 * Adds files to a canvas one at a time, so that one that can't be read doesn't stop the rest.
 * `spotFor` places each; without it Rust finds every file a free spot under the existing cards.
 */
export async function addFilesTo(
  canvasId: string,
  paths: string[],
  spotFor: (i: number) => Point | Promise<Point> = () => defaultSpot(canvasId),
): Promise<AddedFiles> {
  const ids: string[] = [];
  const failed: AddedFiles["failed"] = [];
  for (const [i, path] of paths.entries()) {
    try {
      const spot = await spotFor(i);
      const created = await api.importFilesToVault([path], canvasId, spot.x, spot.y);
      ids.push(...created.map((o) => o.id));
    } catch (e) {
      failed.push({ path, error: String(e) });
    }
  }
  return { ids, failed };
}

/** Where file `i` of several goes on a canvas that is open: a cascade from one spot, like a drop. */
export const cascadeFrom = (at: Point) => (i: number) => ({ x: at.x + i * 28, y: at.y + i * 28 });

export async function addBookmarkToInbox(inboxId: string, url: string): Promise<string> {
  const spot = await defaultSpot(inboxId);
  const o = await api.createObject({
    type: "bookmark",
    title: null,
    content: url,
    source: "inbox",
    canvasId: inboxId,
    canvasX: spot.x,
    canvasY: spot.y,
  });
  return o.id;
}

export async function addCanvasToInbox(inboxId: string, name: string): Promise<string> {
  const spot = await defaultSpot(inboxId);
  return (await api.createCustomCanvas(name, inboxId, spot.x, spot.y)).id;
}

/** Returns the new Collection's id. Its box is kept clear of every card and box (v0.31.1). */
export async function addBoxToInbox(inboxId: string, name: string): Promise<string> {
  const [spot, cards, collections] = await Promise.all([
    defaultSpot(inboxId),
    api.listCanvasObjects(inboxId),
    api.listCollections(),
  ]);
  const at = freeBoxSpot({ x: spot.x, y: spot.y }, BOX_W, BOX_H, [
    ...collections.flatMap((c) => (c.canvasBox ? [c.canvasBox] : [])),
    ...cards.map((o) => ({ x: o.canvasX ?? 100, y: o.canvasY ?? 100, w: CARD_W, h: CARD_H })),
  ]);
  return (await api.createCollection(name, at.x, at.y, BOX_W, BOX_H)).id;
}
