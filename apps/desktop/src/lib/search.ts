import type { TesseractObject } from "@tesseract/shared";

// Client-side title search over the already-fetched Object list (v0.6, D1/§5.2).
// No dedicated search command exists yet (that's v0.9) — for a single-user vault
// this scales fine, and `listObjects` already returns most-recently-modified first.
export function searchObjects(
  objects: TesseractObject[],
  query: string,
  opts: { excludeId?: string; limit?: number } = {},
): TesseractObject[] {
  const q = query.trim().toLowerCase();
  const limit = opts.limit ?? 20;
  const matches = objects.filter((o) => {
    if (o.id === opts.excludeId) return false;
    if (!q) return true;
    const label = (o.title ?? o.aiTitle ?? "").toLowerCase();
    return label.includes(q);
  });
  return matches.slice(0, limit);
}

export function objectLabel(o: Pick<TesseractObject, "title" | "aiTitle">): string {
  return o.title ?? o.aiTitle ?? "Untitled";
}
