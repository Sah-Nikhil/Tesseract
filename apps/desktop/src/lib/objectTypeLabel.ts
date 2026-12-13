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

/** The label with a count in front: "1 PDF", "2 Canvases". */
export function objectTypeCount(type: string, count: number): string {
  const label = objectTypeLabel(type);
  if (count === 1) return `1 ${label}`;
  return `${count} ${label.endsWith("s") ? `${label}es` : `${label}s`}`;
}
