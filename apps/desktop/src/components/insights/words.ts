import type { CollectionTagPayload, ImportPlacementPayload, TesseractObject } from "@tesseract/shared";
import { titleFor } from "../../lib/objectTitle";
import { contentBlocks } from "../../lib/tiptap";

/** v0.40.4: what the Insights screen says, worked out from the data. No React here. */

const list = (names: string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Tag names a sentence can carry before it stops being one. */
const TAGS_NAMED = 3;

/**
 * Why two Objects may belong together, as one sentence. Rust writes the reasons as short notes
 * (`insights/scan.rs`, `detect_relationships`): "same Collection", "shares tags: a, b" and
 * `both linked to "Title"`. A note in any other form is left out rather than shown raw.
 */
export function whyConnected(evidence: readonly string[]): string {
  const reasons = evidence.flatMap((e) => {
    if (e === "same Collection") return ["are in the same folder"];
    const tags = /^shares tags: (.+)$/s.exec(e)?.[1].split(", ");
    if (tags) {
      const more = tags.length - TAGS_NAMED;
      const named = more > 0 ? [...tags.slice(0, TAGS_NAMED), `${more} more`] : tags;
      return [`share the ${tags.length === 1 ? "tag" : "tags"} ${list(named)}`];
    }
    const peer = /^both linked to "(.+)"$/s.exec(e)?.[1];
    return peer ? [`both link to “${peer}”`] : [];
  });
  if (reasons.length === 0) return "These two seem to belong together";
  const last = reasons.pop();
  if (reasons.length === 0) return `These two ${last}`;
  const before = reasons.join(", ");
  // A comma before the last "and" when what comes before it already has one.
  const joint = /,| and /.test(before) ? ", and" : " and";
  return `These two ${before}${joint} ${last}`;
}

export const thingCount = (n: number) => `${n} thing${n === 1 ? "" : "s"}`;

/** The Tag a folder's name would become (Rust stores Tag names this way). */
export const folderTag = (p: CollectionTagPayload) => p.collectionName.trim().toLowerCase();

export const folderTagLine = (p: CollectionTagPayload) =>
  `${thingCount(p.objectIds.length)} in ${p.collectionName} could be tagged ${folderTag(p)}`;

export const importLine = (p: ImportPlacementPayload) =>
  `${p.objectIds.length} note${p.objectIds.length === 1 ? "" : "s"} imported into ${p.collectionName}`;

/** More than any card has room for; the card cuts the text where it ends. */
const TEXT_MAX = 600;

const plain = (s: string) => s.replace(/\s+/g, " ").trim();
const bare = (s: string) => plain(s).toLowerCase().replace(/[.:!?…]+$/, "");

/** What an Object says, for its card: its own words first, then what was written about it. */
function sources(o: TesseractObject): string[][] {
  const summary = o.aiSummary ? [o.aiSummary] : [];
  switch (o.type) {
    case "note":
      // A note's first line is its title.
      return [contentBlocks(o.content, o.contentFormat).slice(1), summary];
    case "bookmark":
    case "website":
      // The content is the address. The user's own words come before the page's.
      return [[o.extBookmark?.comment ?? ""], [o.extBookmark?.pageDescription ?? ""], summary];
    case "image":
    case "video":
    case "canvas_drawing":
    case "custom_canvas":
      // The content is a caption written for search, or a drawing's scene.
      return [summary];
    case "pdf":
      return [summary, contentBlocks(o.content, o.contentFormat)];
    default:
      return [contentBlocks(o.content, o.contentFormat), summary];
  }
}

/** The text under a card's title, or `null` when the title says it all. */
export function cardText(o: TesseractObject): string | null {
  const title = bare(titleFor(o));
  for (const source of sources(o)) {
    const parts = source.map(plain).filter(Boolean);
    while (parts.length > 0 && bare(parts[0]) === title) parts.shift();
    if (parts.length > 0) return parts.join(" ").slice(0, TEXT_MAX);
  }
  return null;
}
