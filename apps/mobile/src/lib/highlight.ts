// v0.35: shows why a search result matched. Pure, no native imports, so jest can pin it.
//
// Keyword search matches each word as a prefix (`ftsMatchQuery`: `meet` finds `meeting`),
// so these do too: a match is a query word at the start of a word in the text.

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function wordsOf(query: string): string[] {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

function matcher(query: string): RegExp | null {
  const words = wordsOf(query);
  if (words.length === 0) return null;
  // `\p{L}\p{N}` rather than `\b`, which only knows ASCII word characters.
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})[\\p{L}\\p{N}]*`, 'giu');
}

/** `text` split into matched and unmatched runs, in order. Joined, they equal `text`. */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const re = matcher(query);
  if (!re) return [{ text, match: false }];
  const out: HighlightSegment[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index;
    if (start > at) out.push({ text: text.slice(at, start), match: false });
    out.push({ text: m[0], match: true });
    at = start + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), match: false });
  return out.length > 0 ? out : [{ text, match: false }];
}

/** A one-line preview is cut at its end, so a match further in would never show. This
 *  starts the text shortly before the first match, at a word boundary. */
export function excerptAround(text: string, query: string, lead = 24): string {
  const re = matcher(query);
  const first = re?.exec(text);
  if (!first || first.index <= lead) return text;
  const from = text.indexOf(' ', first.index - lead);
  const start = from === -1 || from >= first.index ? first.index : from + 1;
  return `…${text.slice(start)}`;
}
