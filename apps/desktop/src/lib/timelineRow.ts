import type { TesseractObject } from "@tesseract/shared";
import { titleFor } from "./objectTitle";
import { contentBlocks } from "./tiptap";

/** Longer than any row is wide: the row cuts the line where it ends. */
const PREVIEW_MAX = 200;

const plain = (s: string) => s.replace(/\s+/g, " ").trim();
/** For comparing with the title: "Packing list." and "packing list" say the same thing. */
const same = (a: string, b: string) => {
  const bare = (s: string) => plain(s).toLowerCase().replace(/[.:!?…]+$/, "");
  return bare(a) === bare(b);
};

/** An Object's text, a paragraph per entry, best source first. */
function texts(o: TesseractObject): string[] {
  const summary = o.aiSummary ? [o.aiSummary] : [];
  switch (o.type) {
    case "note":
      // A note's first line is its title.
      return contentBlocks(o.content, o.contentFormat).slice(1);
    case "bookmark":
    case "website": {
      // The content is the address. The user's own words come before the page's.
      const said = o.extBookmark?.comment || o.extBookmark?.pageDescription;
      return said ? [said] : summary;
    }
    case "image":
    case "video":
    case "canvas_drawing":
    case "custom_canvas":
      // The content is a caption written for search, or a drawing's scene.
      return [];
    case "pdf":
      return summary.length > 0 ? summary : contentBlocks(o.content, o.contentFormat);
    default: {
      const own = contentBlocks(o.content, o.contentFormat);
      return own.length > 0 ? own : summary;
    }
  }
}

/** The one line under a Timeline row's title, or `null` when the title says it all. */
export function previewFor(o: TesseractObject): string | null {
  const title = titleFor(o);
  const parts = texts(o).map(plain).filter(Boolean);
  while (parts.length > 0 && same(parts[0], title)) parts.shift();
  return parts.join(" ").slice(0, PREVIEW_MAX) || null;
}
