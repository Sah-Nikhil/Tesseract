// v0.37.1 (ADR-0060, 2026-12-10) — a voice memo's Hindi transcript on the phone: what the push
// sends, what the pull stores, and which memos a change of the Hindi script rewrites.
//
// A memo whose recognizer text held Devanagari keeps that text in `objects.transcript_original`;
// `content`, `content_text` and `transcript_segments` show it in the Vault's script. Each device
// re-derives its own copy (`planRederive` here, `ai::romanize::rederive_all` on the desktop)
// without moving `modified_at` or `needs_push`: both run the same rules on the same setting, so
// they agree without sending rewritten memos through last-write-wins. A hand edit (`'user'`)
// freezes the memo. Pure, so jest reaches it; `db/queries.ts` runs the statements.
import {
  originalColumn,
  originalRepresents,
  originalToColumn,
  sameTimings,
  timeOriginalByLines,
  type TranscriptSegment,
  paragraphsDoc,
  parseOriginalColumn,
  shownTranscript,
  userMemoWords,
  type HindiScript,
  type RomanizeOverrides,
  type TranscriptOriginal,
} from '@tesseract/shared';

import { flattenTiptap } from '../db/flatten';
import { wrapPlainText } from './tiptap';
import { parseSegmentsColumn, segmentsColumn } from './transcript-segments';

/** The push field. Fix round 1 (B1): every voice memo says — its original, or an explicit
 *  `null`, "the recognizer's words have none". Round 8: an original that no longer matches the
 *  words (stale) is sent as `null` with `transcriptOriginalStale: true`, so no peer derives over
 *  the words from it, and a round-8 desktop keeps its own copy marked stale. Other types send
 *  nothing. */
export function pushedTranscriptOriginal(
  type: string,
  original: TranscriptOriginal | null | undefined,
  stale = false,
): { transcriptOriginal?: TranscriptOriginal | null; transcriptOriginalStale?: boolean } {
  if (type !== 'voice_memo') return {};
  // Round 9 (review finding 6): the mark goes out even when this phone holds no original itself.
  if (stale) return { transcriptOriginal: null, transcriptOriginalStale: true };
  // Round 7: with its pinned spellings, so the desktop shows it spelled the same way.
  return {
    transcriptOriginal: original
      ? {
          text: original.text,
          segments: original.segments,
          ...(original.spellings ? { spellings: original.spellings } : {}),
          // v0.40: the desktop's clean version goes back with it.
          ...(original.clean ? { clean: original.clean } : {}),
        }
      : null,
  };
}

/** What this phone has for a memo when a pull arrives. */
export interface LocalOriginalState {
  column: unknown;
  stale?: unknown;
  /** Round 10: the row's type. Words of a row that isn't a voice memo (a note it became) are
   *  no transcript, so they never count as an echo. Absent: a voice memo. */
  type?: unknown;
  words?: unknown;
  edit?: unknown;
  segments?: unknown;
}

/**
 * The pull's original and its stale mark. Round 8 (the principle after four data-losing
 * comparisons): **a pull never deletes an original**. Only an original the desktop explicitly
 * serves replaces it (clearing the stale mark); one served without pinned spellings that is the
 * same text keeps this phone's pins (review finding 2: a round-6 desktop drops them).
 *
 * Served `null` or nothing (an older desktop, one that never had it, or its copy is stale):
 * the phone keeps its original. It stays current only when the served words are words this phone
 * already has — the memo's transcript or kept edit — or one of the original's shown forms, with
 * the same timings when timings are served; anything else (new words, or the same words with
 * new timings: review finding 3) marks it stale: the memo shows the served words as they came,
 * and nothing derives over them.
 */
export function pulledOriginal(
  type: string,
  served: TranscriptOriginal | null | undefined,
  servedStale: boolean | undefined,
  local: LocalOriginalState,
  servedWords: string,
  servedSegments: readonly TranscriptSegment[] | null | undefined,
  overrides: RomanizeOverrides = new Map(),
): { column: string | null; stale: 0 | 1 } {
  if (type !== 'voice_memo') return { column: null, stale: 0 };
  const kept = parseOriginalColumn(local.column);
  if (served && typeof served.text === 'string' && servedStale !== true) {
    const same = kept && kept.text === served.text ? kept : null;
    const spellings = served.spellings ?? same?.spellings ?? null;
    // Round 11 (review of round 10, finding 4): the same recognizer text served without lines
    // (a peer that pulled it before it was timed) keeps the lines this phone has for it.
    // Round 12 (review of round 11, finding 7): served with an empty list of lines too. The same
    // recognizer text has the same timings; an empty list is a peer that has none, not a reason to
    // erase this phone's.
    const servedLines = served.segments && served.segments.length > 0 ? served.segments : null;
    const segments = servedLines ?? same?.segments ?? served.segments ?? null;
    // v0.40: a desktop that knows nothing of the clean version serves the same text without it.
    const clean = served.clean ?? same?.clean ?? null;
    const column = originalColumn(served.text, segments, spellings, clean);
    // An "original" with no Devanagari is no original: read like `null` below.
    if (column !== null) return { column, stale: 0 };
  }
  // Round 9 (review finding 6): a phone with no original of its own still keeps the desktop's
  // stale mark, so a first sync shows why the memo's words don't follow the script setting.
  if (!kept) return { column: null, stale: servedStale === true ? 1 : 0 };
  const column = originalToColumn(kept);
  if (servedStale === true) return { column, stale: 1 };
  const wasStale = local.stale === 1 || local.stale === true;
  const squash = (s: unknown) => (typeof s === 'string' ? s.split(/\s+/).filter(Boolean).join(' ').toLowerCase() : null);
  const echo = squash(servedWords);
  // Round 10 (review of round 9, finding 2): a memo that became a note and returns as a memo
  // with the note's words ("Water the fern.") brings new words, not the transcript echoed back:
  // the note's body is never compared, or the unrelated Hindi original would derive over them.
  // Round 11 (review of round 10, finding 6): nor the memo's kept hand edit. Across a type change
  // the served words are a note's body coming back, so matching the old edit says nothing about
  // the original either.
  const stillMemo = local.type === undefined || local.type === 'voice_memo';
  const words = stillMemo ? local.words : null;
  const edit = stillMemo ? local.edit : null;
  const sameWords = echo !== null && echo !== '' && (echo === squash(words) || echo === squash(edit));
  const matches = sameWords || originalRepresents(kept, servedWords, overrides);
  // Lines: different times on lines this phone already had are another transcript (round 8,
  // finding 3: stale); lines added to words that had none are an older desktop's timing pass
  // (round 9, finding 5: still current, and an untimed original takes them).
  const had = parseSegmentsColumn(local.segments) ?? [];
  const lines = servedSegments ?? [];
  if (servedSegments !== undefined && had.length === 0 && lines.length > 0) {
    const timed = matches && !wasStale ? timeOriginalByLines(kept, lines, overrides) : null;
    return { column: (timed && originalToColumn(timed)) ?? column, stale: matches && !wasStale ? 0 : 1 };
  }
  const timingsChanged = servedSegments !== undefined && had.length > 0 && !sameTimings(lines, had);
  return { column, stale: matches && !timingsChanged && !wasStale ? 0 : 1 };
}

/** A row `REDERIVE_CANDIDATES_SQL` reads. */
export interface RederiveRow {
  id: string;
  transcript_original: unknown;
  content_text: unknown;
  transcript_segments: unknown;
  // Round 4: an edited memo's kept edit and view.
  transcript_by?: unknown;
  transcript_user_edit?: unknown;
  transcript_view?: unknown;
}

/** One memo to rewrite: its shown words (Tiptap and plain) and lines in the script. */
export interface RederiveUpdate {
  /** Round 4: set for an edited memo — the kept edit and view the plan read (the write's guard). */
  user?: { edit: string; view: string | null };
  id: string;
  original: string;
  content: string;
  contentText: string;
  segments: string | null;
}

/** The memos whose shown transcript differs from their original in `script`. A row with an
 *  unreadable original is left alone (it shows its stored words, never wrong). */
export function planRederive(rows: readonly RederiveRow[], script: HindiScript): RederiveUpdate[] {
  const out: RederiveUpdate[] = [];
  for (const r of rows) {
    const original = parseOriginalColumn(r.transcript_original);
    if (!original || typeof r.transcript_original !== 'string') continue;
    if (r.transcript_by === 'user') {
      // Round 4: the kept edit, or the original (the memo's view, in Devanagari). An edit from
      // before round 4 has no kept copy and is left as it is.
      if (typeof r.transcript_user_edit !== 'string') continue;
      const words = userMemoWords(original, r.transcript_user_edit, r.transcript_view, script);
      const lines = words.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const showsEdit = words === r.transcript_user_edit;
      const content = showsEdit ? paragraphsDoc(lines) : wrapPlainText(words);
      const contentText = flattenTiptap(content);
      // Round 6 (review N-4): while the original shows, so do its timed lines.
      const segments = showsEdit ? null : segmentsColumn(original.segments);
      const storedSegments = typeof r.transcript_segments === 'string' ? r.transcript_segments : null;
      if (r.content_text === contentText && storedSegments === segments) continue;
      out.push({
        id: r.id,
        original: r.transcript_original,
        content,
        contentText,
        segments,
        user: { edit: r.transcript_user_edit, view: typeof r.transcript_view === 'string' ? r.transcript_view : null },
      });
      continue;
    }
    // Round 7 (review B2): spelled with the memo's own pinned spellings, never the current
    // table, so learning or deleting a spelling changes no memo already transcribed.
    const shown = shownTranscript(original, script);
    const content = wrapPlainText(shown.text);
    const contentText = flattenTiptap(content);
    const segments = segmentsColumn(shown.segments);
    const storedSegments = typeof r.transcript_segments === 'string' ? r.transcript_segments : null;
    if (r.content_text === contentText && storedSegments === segments) continue;
    out.push({ id: r.id, original: r.transcript_original, content, contentText, segments });
  }
  return out;
}

/** Round 3: a short fingerprint of the personal spellings, part of the phone's full-pass marker
 *  (`derivedMarker`), so a spelling learned or pulled re-derives every memo once. */
export function overridesFingerprint(overrides: RomanizeOverrides): string {
  const text = [...overrides].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([w, l]) => `${w}=${l}`).join('\n');
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${overrides.size}.${h.toString(16)}`;
}

/** A row `BACKFILL_CANDIDATES_SQL` reads. */
export interface BackfillRow {
  id: string;
  content: unknown;
  transcript_segments: unknown;
}

/**
 * Round 3 (the user's decision of 2026-12-12): the originals for memos from before v0.37.1 —
 * their stored words (the recognizer's Devanagari) and their lines, kept only while the lines
 * are exactly those words. The desktop's `ai::romanize::backfill_originals` is the same rule.
 */
export function planBackfill(rows: readonly BackfillRow[]): { id: string; original: string }[] {
  const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');
  const out: { id: string; original: string }[] = [];
  for (const r of rows) {
    if (typeof r.content !== 'string') continue;
    const text = flattenTiptap(r.content);
    const segs = parseSegmentsColumn(r.transcript_segments);
    const matching = segs && squash(segs.map((s) => s.text).join(' ')) === squash(text) ? segs : null;
    const original = originalColumn(text, matching);
    if (original !== null) out.push({ id: r.id, original });
  }
  return out;
}

// --- Round 4 (2026-12-12): the user's edit kept beside the original ---------------------------

/** The push fields: every voice memo says its kept edit and view (`null` = none / the edit). */
export function pushedUserEditAndView(
  type: string,
  edit: string | null | undefined,
  view: string | null | undefined,
): { transcriptUserEdit?: string | null; transcriptView?: 'original' | null } {
  if (type !== 'voice_memo') return {};
  return { transcriptUserEdit: edit ?? null, transcriptView: view === 'original' ? 'original' : null };
}

/**
 * The pull's kept edit and view (the desktop's `incoming_user_edit_and_view`, mirrored):
 * - the edit: a string the desktop serves is taken; `null` or absent (an older desktop, or one
 *   that never had it) keep ours while the served words are still that edit or the original
 *   (either script), and drop it for new words;
 * - the view: what a v0.37.1 desktop serves (`null` = the edit); absent keeps ours on the same
 *   words.
 */
export function pulledUserEditAndView(
  type: string,
  servedEdit: string | null | undefined,
  servedView: string | null | undefined,
  local: { edit: unknown; view: unknown; original: unknown },
  servedWords: string,
  overrides: RomanizeOverrides = new Map(),
): { edit: string | null; view: string | null } {
  if (type !== 'voice_memo') return { edit: null, view: null };
  const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  const localEdit = typeof local.edit === 'string' ? local.edit : null;
  const original = parseOriginalColumn(local.original);
  const same =
    (localEdit !== null && squash(localEdit) === squash(servedWords)) ||
    (original !== null && originalRepresents(original, servedWords, overrides));
  const edit = typeof servedEdit === 'string' && servedEdit.trim() !== '' ? servedEdit : same ? localEdit : null;
  const view =
    servedView !== undefined ? (servedView === 'original' ? 'original' : null) : same && local.view === 'original' ? 'original' : null;
  return { edit, view };
}
