import { objectTypeForMime } from './share-classify';
import { ATTACH_TOASTS, TOAST_MAX_CHARS } from './toast-messages';

// v0.31.13: the Stream composer's Attach button. The native half
// (`modules/share-intent/`, `FilePick.kt`) opens Android's file picker and writes every
// picked file to the share spool, the same entry a share writes, so `share-drain.ts` and
// `share-classify.ts` turn a pick into exactly the Object a share of that file would be.
// This file holds the decisions around that: what the picker offers, how to read its
// answer, and what the toast says. Pure, so jest reaches it.

/** What the picker offers: the four families `objectTypeForMime` maps to an Object
 *  Type, the same list as the share target's manifest. Android only uses it to filter
 *  the picker; each picked file is classified again after the copy. */
export const ATTACH_MIME_TYPES: readonly string[] = [
  'image/*',
  'application/pdf',
  'video/*',
  'audio/*',
  'application/ogg',
];

/** `ShareItem.MAX_BYTES` in Kotlin: the same per-file limit as a share. */
export const ATTACH_MAX_BYTES = 200_000_000;

export type PickOutcome = 'spooled' | 'too_large' | 'unsupported' | 'failed';

export interface PickedFile {
  /** The spool id, which becomes the Object id. Absent when the file was never read. */
  id: string | null;
  name: string;
  mime: string;
  outcome: PickOutcome;
}

export type PickResult =
  | { status: 'cancelled' }
  | { status: 'error'; reason: string }
  | { status: 'picked'; files: PickedFile[] };

const OUTCOMES: readonly PickOutcome[] = ['spooled', 'too_large', 'unsupported', 'failed'];

/** Reads `pickFilesIntoSpool`'s JSON. Anything malformed is an `error`, never a throw;
 *  an item with an outcome this build does not know counts as `failed`. A pick with no
 *  files is a cancel. */
export function parsePickResult(raw: string): PickResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { status: 'error', reason: 'not JSON' };
  }
  if (typeof data !== 'object' || data === null) return { status: 'error', reason: 'not an object' };
  const d = data as Record<string, unknown>;
  if (d.status === 'cancelled') return { status: 'cancelled' };
  if (d.status === 'error') {
    return { status: 'error', reason: typeof d.reason === 'string' ? d.reason : 'unknown' };
  }
  if (d.status !== 'picked' || !Array.isArray(d.items)) return { status: 'error', reason: 'unknown answer' };

  const files = d.items.map((item: unknown): PickedFile => {
    const f = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const outcome = OUTCOMES.find((o) => o === f.outcome) ?? 'failed';
    return {
      id: typeof f.id === 'string' ? f.id : null,
      name: typeof f.name === 'string' ? f.name : '',
      mime: typeof f.mime === 'string' ? f.mime : '',
      outcome,
    };
  });
  return files.length === 0 ? { status: 'cancelled' } : { status: 'picked', files };
}

/** The files now waiting in the spool, which the drain makes captures. */
export function spooledFiles(result: PickResult): PickedFile[] {
  return result.status === 'picked' ? result.files.filter((f) => f.outcome === 'spooled') : [];
}

/** A picked voice note or song is queued for `decode`, so the pipeline has work only
 *  when one of the spooled files is audio. */
export function pickNeedsPipeline(result: PickResult): boolean {
  return spooledFiles(result).some((f) => objectTypeForMime(f.mime) === 'voice_memo');
}

const LIMIT = `${ATTACH_MAX_BYTES / 1_000_000} MB`;

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The toast after a pick, or null when there is nothing to say: a cancel, a second
 *  tap while the picker was opening, or every file attached (the new bubbles say so).
 *  Always at most `TOAST_MAX_CHARS`. */
export function attachToast(result: PickResult): string | null {
  if (result.status === 'cancelled') return null;
  if (result.status === 'error') return result.reason === 'busy' ? null : ATTACH_TOASTS.noPicker;

  const n = (o: PickOutcome) => result.files.filter((f) => f.outcome === o).length;
  const attached = n('spooled');
  const tooLarge = n('too_large');
  const unsupported = n('unsupported');
  const failed = n('failed');
  const skipped = tooLarge + unsupported + failed;
  if (skipped === 0) return null;

  // One file, and it did not make it: say why, about "that file".
  if (attached === 0 && skipped === 1) {
    if (tooLarge === 1) return `That file is over the ${LIMIT} limit.`;
    if (unsupported === 1) return ATTACH_TOASTS.unsupported;
    return ATTACH_TOASTS.unreadable;
  }

  const head = attached === 0 ? 'Nothing attached.' : `${count(attached, 'file', 'files')} attached.`;
  const reasons = [
    tooLarge > 0 ? `${count(tooLarge, 'was', 'were')} over the ${LIMIT} limit.` : null,
    unsupported > 0
      ? unsupported === 1
        ? "1 isn't a photo, PDF, video or audio file."
        : `${unsupported} aren't photos, PDFs, videos or audio.`
      : null,
    failed > 0 ? `${failed} couldn't be read.` : null,
  ].filter((r): r is string => r !== null);
  const full = [head, ...reasons].join(' ');
  if (full.length <= TOAST_MAX_CHARS) return full;
  // Several reasons at once: the count alone still fits.
  return `${head} ${count(skipped, 'was', 'were')} skipped.`;
}
