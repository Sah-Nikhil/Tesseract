// v0.39 (ADR-0057): what the vision model read in a drawing's picture, tidied for display.
//
// Rust stores the reply as the model wrote it (`DRAWING_READ_PROMPT` asks for two labelled
// parts, `Words:` then `Shows:`). The Drawing editor shows it read-only, without the labels:
// the words found, then the description. A reply that doesn't follow the format is shown as it
// came, so a reading is never hidden just because the model wandered.

export type TidyReading =
  /** The labelled format: `words` without "none", `shows` without its label (null when empty). */
  | { kind: "parts"; words: string[]; shows: string | null }
  /** No labels found: the reply as it came, trimmed. */
  | { kind: "raw"; text: string };

/** A label at the start of a line: `Words:`, `**Words:**`, `- Shows -`, any case. */
const LABEL = /^[\s>*_#-]*(words|shows)[\s*_]*[:\-–][\s*_]*/i;
/** A list marker in front of a phrase: `- `, `* `, `• `, `1. `, `1) `. */
const BULLET = /^\s*(?:[-*•·]|\d+[.)])\s+/;
/** The model's "nothing here": none, None., (none), "none", n/a, nothing. */
const NONE = /^[("'“]*\s*(none|n\/a|nothing|no words|no text)\s*[.)"'”]*$/i;

function cleanPhrase(line: string): string {
  return line.replace(BULLET, "").replace(/\s+/g, " ").trim();
}

/** Tidy a raw reading; null when there is nothing to show. */
export function tidyReading(raw: string | null | undefined): TidyReading | null {
  const text = (raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return null;
  const words: string[] = [];
  const shows: string[] = [];
  let section: "words" | "shows" | null = null;
  let sawLabel = false;
  for (const line of text.split("\n")) {
    const m = LABEL.exec(line);
    if (m) {
      sawLabel = true;
      section = m[1].toLowerCase() === "words" ? "words" : "shows";
      const rest = line.slice(m[0].length);
      if (section === "words") {
        // "Words: cell, house" on one line: commas separate phrases only on the label's own line.
        for (const part of rest.split(/\s*[,;]\s*/)) {
          const p = cleanPhrase(part);
          if (p) words.push(p);
        }
      } else if (rest.trim()) {
        shows.push(rest.trim());
      }
      continue;
    }
    if (section === "words") {
      const p = cleanPhrase(line);
      if (p) words.push(p);
    } else if (section === "shows") {
      if (line.trim()) shows.push(line.trim());
    }
  }
  if (!sawLabel) return { kind: "raw", text };
  const kept = words.filter((w) => !NONE.test(w));
  const description = shows.join(" ").replace(/\s+/g, " ").trim();
  if (kept.length === 0 && !description) return null;
  return { kind: "parts", words: kept, shows: description || null };
}

/** A drawing's reading as `get_object` reports it. */
export interface ReadingState {
  reading: string | null;
  pending: boolean;
  /** Fix round 2 (review R15): the caption job failed for good; nothing is pending. */
  failed?: boolean;
}

/** Two answers that show the same thing. */
export function sameReading(a: ReadingState, b: ReadingState): boolean {
  return a.reading === b.reading && a.pending === b.pending && !!a.failed === !!b.failed;
}

/** How often an open drawing asks whether its reading has arrived. */
export const READING_POLL_MS = 4000;

/**
 * v0.39 fix round 1 (review P3-1): while the reading is pending, ask again every `intervalMs`
 * and report each answer that differs — only the reading; the scene on screen is never touched.
 * Stops once it isn't pending (read, or failed for good: review R15), or when the returned stop
 * function is called; an answer that arrives after that is ignored.
 *
 * Fix round 3 (review r2 F9): `immediate` asks at once (Rust said the reading may have changed:
 * `drawing-reading-changed`, or a new picture was saved), and keeps asking until one ask has
 * succeeded — a failed ask never ends the watch, whatever the last answer was.
 */
export function watchReading(
  get: () => Promise<ReadingState>,
  initial: ReadingState,
  onChange: (r: ReadingState) => void,
  intervalMs = READING_POLL_MS,
  opts: { immediate?: boolean } = {},
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = initial;
  /** No ask has succeeded yet since an immediate watch began. */
  let owed = opts.immediate === true;
  const tick = async () => {
    try {
      const r = await get();
      if (stopped) return;
      owed = false;
      if (!sameReading(r, last)) {
        last = r;
        onChange(r);
      }
    } catch {
      // The next tick asks again.
    }
    if (!stopped && (owed || (last.pending && !last.failed))) timer = setTimeout(() => void tick(), intervalMs);
  };
  if (owed) void tick();
  else if (initial.pending && !initial.failed) timer = setTimeout(() => void tick(), intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
