// v0.31.2 — how much of Whisper's 30-second window to encode, and a guard for the one
// failure a shorter window showed.
//
// Whisper always encodes a 30-second window: a 3-second memo is padded with 27 seconds of
// silence and costs the phone about as much as a 30-second one (~55 s of CPU). whisper.cpp's
// `audio_ctx` encodes only the start of the window, 50 positions per second of audio (1500 =
// the full 30 s). whisper.rn doesn't pass it for Whisper, so `patches/whisper.rn@0.7.4.patch`
// adds `audioCtx`. The sizes below were measured, not derived: see
// `docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`.
//
// Pure, no native imports, so jest can pin it (`transcription.ts` has the native side).

/** whisper.cpp's "use the model's own window" (1500 positions, 30 s). */
export const FULL_WINDOW = 0

/** Audio positions per second of audio in whisper.cpp's encoder. */
export const POSITIONS_PER_SECOND = 50

/**
 * `[longest memo in seconds, audio_ctx]`, shortest first. Fixed sizes, never
 * "duration × 50 + padding": fitted windows repeated or garbled a sentence on 3 of 6 test
 * clips, while 512 and 768 were word-perfect on every clip that fit. Each step keeps at least
 * a second spare (512 covers 10.24 s, 768 covers 15.36 s), because audio past the window's
 * end is silently cut from the transcript.
 */
export const WINDOW_STEPS: readonly (readonly [number, number])[] = [
  [9, 512],
  [14, 768],
]

/** The model's own window in audio positions (30 s). An `audioCtx` of this or more,
 *  or `FULL_WINDOW`, encodes all of it. */
export const MODEL_WINDOW_POSITIONS = 1500

/**
 * v0.31.10 (ADR-0049): whether a transcript made with this `audioCtx` is a draft, i.e.
 * the window was shortened below the model's own. whisper.cpp calls `audio_ctx`
 * experimental and the model was trained only on the full window; on the test phone a
 * short window repeated or invented words, so the desktop re-transcribes these memos
 * on the full window and its transcript replaces the phone's (`transcript_by`).
 */
export function isDraftWindow(audioCtx: number): boolean {
  return Number.isFinite(audioCtx) && audioCtx > FULL_WINDOW && audioCtx < MODEL_WINDOW_POSITIONS
}

/** The `audioCtx` to transcribe a memo of `durationS` seconds with. Unknown → full. */
export function audioCtxFor(durationS: number | null): number {
  if (durationS === null || !Number.isFinite(durationS) || durationS <= 0) return FULL_WINDOW
  for (const step of WINDOW_STEPS) {
    if (durationS <= step[0]) return step[1]
  }
  return FULL_WINDOW
}

/** How many bytes of a WAV to read to find its `fmt ` and `data` chunks. */
export const WAV_HEAD_BYTES = 4096

function ascii(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0)
}

/**
 * Seconds of audio in a WAV, from the first bytes of the file and its size: the `data`
 * chunk's length over the `fmt ` chunk's byte rate. Null when this isn't a WAV it can read,
 * so the caller falls back to the full window (today's behaviour) rather than guessing.
 *
 * A `data` length of 0 or 0xFFFFFFFF (a header written before the recording ended), or one
 * running past the end of the file, is replaced by what the file actually holds.
 */
export function wavDurationSeconds(head: Uint8Array, fileSize: number): number | null {
  if (head.length < 12 || ascii(head, 0) !== 'RIFF' || ascii(head, 8) !== 'WAVE') return null
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  let byteRate = 0
  let pos = 12
  while (pos + 8 <= head.length) {
    const id = ascii(head, pos)
    const size = view.getUint32(pos + 4, true)
    const body = pos + 8
    if (id === 'fmt ') {
      if (body + 12 > head.length) return null
      byteRate = view.getUint32(body + 8, true)
    } else if (id === 'data') {
      if (byteRate <= 0) return null
      const available = Math.max(0, fileSize - body)
      const length = size === 0 || size === 0xffffffff || size > available ? available : size
      return length / byteRate
    }
    // Chunks are padded to an even length.
    pos = body + size + (size % 2)
  }
  return null
}

/**
 * v0.31.12: how many seconds of audio a transcription covered, for Diagnostics and
 * `TranscriptResult.durationSeconds`. The WAV's real length when it could be read
 * (`wavDurationSeconds`), else the end of Whisper's last segment (centiseconds), else 0.
 *
 * The segment's timestamp used to be the only source, and on a shortened window it is
 * wrong: a 7 s memo was stamped 11 s (2026-09-30), so the line read "11s audio" with a
 * realtime factor computed from it. It stays the fallback for a header that can't be read.
 */
export function audioSecondsOf(wavSeconds: number | null, lastSegmentEndCs: number | null | undefined): number {
  if (wavSeconds !== null && Number.isFinite(wavSeconds) && wavSeconds > 0) return wavSeconds
  if (typeof lastSegmentEndCs === 'number' && Number.isFinite(lastSegmentEndCs) && lastSegmentEndCs > 0) {
    return lastSegmentEndCs / 100
  }
  return 0
}

/** Lowercase letters and digits only, so "Buy milk." and "buy milk" count as the same line. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Drop a segment that repeats what came before it: the segment just before, or the whole
 * transcript so far. On TTS clips every repeat was the sentence again; on a real-mic memo it
 * was the entire transcript again as one extra segment, stamped past the end of the audio
 * (timestamps are unreliable with a shortened window, so they aren't used). Empty segments
 * are kept and don't reset the comparison.
 *
 * v0.31.10: also a segment of two or more words that equals ANY earlier kept segment. On
 * 2026-09-30 the phone ended "Short chair test. / Pick up the dry cleaning on Friday." with
 * "Short chair test." again, which neither rule above catches. A one-word line that comes
 * back later ("Yes." … "Yes.") is kept: people do say that twice, and one word repeated
 * costs nothing if it was invented. The desktop's full-window transcript replaces a
 * short-window one anyway (ADR-0049); this is for the draft the user reads first.
 */
export function dropRepeatedSegments<T extends { text: string }>(segments: readonly T[]): T[] {
  const kept: T[] = []
  const earlier = new Set<string>()
  let previous = ''
  let soFar = ''
  for (const segment of segments) {
    const text = normalise(segment.text)
    if (text !== '') {
      if (text === previous || text === soFar) continue
      if (text.includes(' ') && earlier.has(text)) continue
    }
    kept.push(segment)
    if (text !== '') {
      previous = text
      soFar = soFar === '' ? text : `${soFar} ${text}`
      earlier.add(text)
    }
  }
  return kept
}
