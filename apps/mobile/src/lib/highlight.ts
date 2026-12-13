// v0.35: shows why a search result matched. Pure, no native imports, so jest can pin it.
//
// Keyword search matches each word as a prefix (`ftsMatchQuery`: `meet` finds `meeting`),
// so these do too: a match is a query word at the start of a word in the text.

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '');
}

/** `text` without its accents, plus where each of its characters came from, so a match found
 *  in it can be marked in the original. FTS's default tokenizer ignores accents, so `cafe`
 *  finds `café`, and a preview that only matched exact letters would show no reason why. */
function foldAccents(text: string): { folded: string; origin: number[] } {
  let folded = '';
  const origin: number[] = [];
  let at = 0;
  for (const char of text) {
    const stripped = stripAccents(char);
    for (let i = 0; i < stripped.length; i += 1) origin.push(at);
    folded += stripped;
    at += char.length;
  }
  origin.push(text.length);
  return { folded, origin };
}

function wordsOf(query: string): string[] {
  return stripAccents(query)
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
  const { folded, origin } = foldAccents(text);
  const out: HighlightSegment[] = [];
  let at = 0;
  for (const m of folded.matchAll(re)) {
    const start = origin[m.index];
    const end = origin[m.index + m[0].length];
    if (start > at) out.push({ text: text.slice(at, start), match: false });
    out.push({ text: text.slice(start, end), match: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), match: false });
  return out.length > 0 ? out : [{ text, match: false }];
}

/** A one-line preview is cut at its end, so a match further in would never show. This
 *  starts the text shortly before the first match, at a word boundary. */
export function excerptAround(text: string, query: string, lead = 24): string {
  const re = matcher(query);
  const { folded, origin } = foldAccents(text);
  const first = re?.exec(folded);
  if (!first) return text;
  const index = origin[first.index];
  if (index <= lead) return text;
  const from = text.indexOf(' ', index - lead);
  const start = from === -1 || from >= index ? index : from + 1;
  return `…${text.slice(start)}`;
}
