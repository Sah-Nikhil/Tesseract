import { UNTITLED_LABEL, type ObjectType } from "@tesseract/shared";

/**
 * What an Object Type is called on screen, in sentence case: "PDF", "Voice memo". The
 * stored value (`pdf`, `voice_memo`) stays in the data; rows and cards show this.
 *
 * `UNTITLED_LABEL` already names every type for an Object with no title, so this only
 * overrides the one that reads as an instruction rather than a type ("New note").
 */
export function objectTypeLabel(type: string): string {
  if (type === "note") return "Note";
  return UNTITLED_LABEL[type as ObjectType] ?? type.replace(/_/g, " ");
}

/**
 * v0.40.4: what a folder holds, in words. `short` names the first `max` kinds and counts the items
 * of the others ("3 Notes · 2 Images · 4 more"); `full` names every kind. They are the same when
 * nothing was left out, so a tooltip knows it has nothing to add.
 */
export function folderContents(counts: readonly { type: string; count: number }[], max: number): { short: string; full: string } {
  const words = counts.map((c) => objectTypeCount(c.type, c.count));
  const rest = counts.slice(max).reduce((n, c) => n + c.count, 0);
  return {
    short: rest > 0 ? [...words.slice(0, max), `${rest} more`].join(" · ") : words.join(" · "),
    full: words.join(" · "),
  };
}

/** The same words, for a narrow tooltip: a line may end between two counts, never inside one. */
export const unbrokenCounts = (contents: string) =>
  contents.split(" · ").map((c) => c.replace(/ /g, "\u00a0")).join(" · ");

/** The label with a count in front: "1 PDF", "2 Canvases". */
export function objectTypeCount(type: string, count: number): string {
  const label = objectTypeLabel(type);
  if (count === 1) return `1 ${label}`;
  return `${count} ${label.endsWith("s") ? `${label}es` : `${label}s`}`;
}
