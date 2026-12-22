// v0.31.31 (ADR-0054) — a voice memo's Whisper segments on the phone: made from
// whisper.rn's result, stored as JSON in `objects.transcript_segments`, read back.
// Pure (no native imports), so jest tests it.
import type { TranscriptSegment } from '@tesseract/shared'

/** whisper.rn's segment: `t0`/`t1` in centiseconds. */
export interface WhisperSegment {
  text: string
  t0: number
  t1: number
}

/**
 * The segments to store, from the segments the transcript was made of (after the repeat
 * filter). Milliseconds; texts trimmed, empty ones dropped; times never go backwards and
 * never past the audio's end (a short window stamps segments past it, v0.31.12), so a
 * tap never seeks beyond the recording. Their texts joined by spaces are the transcript.
 */
export function segmentsToStore(
  kept: readonly WhisperSegment[],
  audioSeconds: number | null,
): TranscriptSegment[] {
  const endCap = audioSeconds && audioSeconds > 0 ? Math.round(audioSeconds * 1000) : Number.POSITIVE_INFINITY
  const out: TranscriptSegment[] = []
  let floor = 0
  for (const s of kept) {
    const text = s.text.split(/\s+/).filter(Boolean).join(' ')
    if (!text || !Number.isFinite(s.t0) || !Number.isFinite(s.t1)) continue
    const startMs = Math.min(endCap, Math.max(floor, Math.round(s.t0 * 10)))
    const endMs = Math.min(endCap, Math.max(startMs, Math.round(s.t1 * 10)))
    floor = startMs
    out.push({ startMs, endMs, text })
  }
  return out
}

/**
 * The segments to store for an engine that gives no per-line times: one line holding the whole
 * transcript, from the start of the memo to its end (v0.37, Parakeet TDT on whisper.rn, whose
 * parakeet.cpp stamps every segment t0 = 0 and t1 = the encoder frame count). Tapping it plays
 * from the start; setup already says per-line tap-to-play won't work with such a model
 * (`perLineTimings: false`). Empty text stores nothing.
 */
export function wholeMemoSegment(transcript: string, audioSeconds: number | null): TranscriptSegment[] {
  const text = transcript.split(/\s+/).filter(Boolean).join(' ')
  if (!text) return []
  const endMs = audioSeconds && audioSeconds > 0 ? Math.round(audioSeconds * 1000) : 0
  return [{ startMs: 0, endMs, text }]
}

/** The transcript text the stored segments stand for: their texts joined by spaces. */
export function transcriptOfSegments(segments: readonly TranscriptSegment[]): string {
  return segments.map((s) => s.text).join(' ')
}

/** The column's value: JSON, or null for none (never `[]`). */
export function segmentsColumn(segments: readonly TranscriptSegment[] | null | undefined): string | null {
  return segments && segments.length > 0 ? JSON.stringify(segments) : null
}

/** Read the column back. Anything that isn't a list of well-formed segments reads as
 *  none: the line view is a convenience, never a reason to fail a read. */
export function parseSegmentsColumn(raw: unknown): TranscriptSegment[] | null {
  if (typeof raw !== 'string' || raw === '') return null
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v) || v.length === 0) return null
    const ok = v.every(
      (s) =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as TranscriptSegment).startMs === 'number' &&
        typeof (s as TranscriptSegment).endMs === 'number' &&
        typeof (s as TranscriptSegment).text === 'string',
    )
    return ok ? (v as TranscriptSegment[]) : null
  } catch {
    return null
  }
}

/** A memo's transcript paragraphs, from its Tiptap content: each top-level block's text.
 *  The same reading as the desktop's `contentBlocks` and Rust's `doc_paragraphs`. */
export function contentParagraphs(content: string | null | undefined): string[] {
  if (!content) return []
  let doc: unknown
  try {
    doc = JSON.parse(content)
  } catch {
    const t = content.trim()
    return t ? [t] : []
  }
  const blocks = (doc as { content?: unknown[] })?.content
  if (!Array.isArray(blocks)) return []
  const textOf = (n: unknown): string => {
    if (!n || typeof n !== 'object') return ''
    const node = n as { text?: unknown; content?: unknown[] }
    const own = typeof node.text === 'string' ? node.text : ''
    return own + (Array.isArray(node.content) ? node.content.map(textOf).join('') : '')
  }
  return blocks.map((b) => textOf(b).trim()).filter((t) => t.length > 0)
}
