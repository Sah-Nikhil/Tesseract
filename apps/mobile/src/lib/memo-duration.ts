// v0.31.17: the length a recorded memo is saved with.
//
// audio-studio's stop reports `durationMs` from the WAV's byte count, but the memo's
// audio (what plays, syncs and is measured) is the m4a its MediaRecorder writes, and
// the two don't always stop together. The native stop sets "not recording" (the WAV
// stops), then joins its recording thread for up to 2 s, and only after that stops
// the MediaRecorder (`AudioRecorderManager.stopRecording`). The thread reads the mic
// under the same lock the stop holds, so when it reaches that read during the stop
// the join waits out its full 2 s and the m4a gets ~2 s more tail than the WAV. On
// 2026-10-02 that gave `duration_ms` 4460 for a 6.40 s m4a.
//
// So the duration comes from the m4a itself when it can be read: the `mvhd` box's
// duration, which is what players and ffprobe report. Only its box headers are
// read, a few small reads, never the audio.
//
// Pure on purpose (no expo imports), so jest can run it; `useMemoRecorder` supplies
// the reads from the file. No spread or array destructuring here: babel would emit a
// `@babel/runtime` helper import that this workspace can't resolve under jest.

/** Reads up to `length` bytes at `offset`; may return fewer at the end of the file. */
export type ByteReader = (offset: number, length: number) => Uint8Array

/** Boxes walked at one level before giving up: an m4a has a handful at the top. */
const MAX_BOXES = 64

function u32(b: Uint8Array, at: number): number {
  return b[at] * 0x1000000 + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])
}

function u64(b: Uint8Array, at: number): number {
  return u32(b, at) * 0x100000000 + u32(b, at + 4)
}

function typeOf(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
}

type Box = { type: string; start: number; headerSize: number; size: number }

/** The box starting at `offset`, or null if its header is unreadable or impossible. */
function boxAt(read: ByteReader, offset: number, end: number): Box | null {
  if (end - offset < 8) return null
  const head = read(offset, Math.min(16, end - offset))
  if (head.length < 8) return null
  const size32 = u32(head, 0)
  const type = typeOf(head, 4)
  let headerSize = 8
  let size = size32
  if (size32 === 1) {
    // 64-bit "largesize" after the type (MediaRecorder uses it for a big `mdat`).
    if (head.length < 16) return null
    headerSize = 16
    size = u64(head, 8)
  } else if (size32 === 0) {
    // The box runs to the end of its parent.
    size = end - offset
  }
  if (size < headerSize || offset + size > end) return null
  return { type, start: offset, headerSize, size }
}

/** The first child of type `type` among the boxes in [from, end). */
function findBox(read: ByteReader, from: number, end: number, type: string): Box | null {
  let offset = from
  for (let i = 0; i < MAX_BOXES && offset < end; i++) {
    const box = boxAt(read, offset, end)
    if (!box) return null
    if (box.type === type) return box
    offset += box.size
  }
  return null
}

/**
 * The length of an MP4/M4A file in ms, from its `moov`/`mvhd` box; null when the file
 * isn't one, is cut short, or says its length is unknown. `size` is the file's size.
 */
export function mp4DurationMs(read: ByteReader, size: number): number | null {
  if (!Number.isFinite(size) || size <= 0) return null
  const moov = findBox(read, 0, size, 'moov')
  if (!moov) return null
  const mvhd = findBox(read, moov.start + moov.headerSize, moov.start + moov.size, 'mvhd')
  if (!mvhd) return null
  const body = read(mvhd.start + mvhd.headerSize, 32)
  if (body.length < 1) return null
  const version = body[0]
  let timescale: number
  let duration: number
  if (version === 0) {
    // version+flags(4) creation(4) modification(4) timescale(4) duration(4)
    if (body.length < 20) return null
    timescale = u32(body, 12)
    duration = u32(body, 16)
    if (duration === 0xffffffff) return null
  } else if (version === 1) {
    // version+flags(4) creation(8) modification(8) timescale(4) duration(8)
    if (body.length < 32) return null
    timescale = u32(body, 20)
    duration = u64(body, 24)
  } else {
    return null
  }
  if (timescale === 0) return null
  const ms = Math.round((duration * 1000) / timescale)
  return Number.isFinite(ms) ? ms : null
}

/**
 * The duration a memo is saved with: the kept audio file's own length when it could
 * be read, else what the recorder reported, else 0.
 */
export function memoDurationMs(fileMs: number | null, recorderMs: number | null | undefined): number {
  if (typeof fileMs === 'number' && Number.isFinite(fileMs) && fileMs > 0) return fileMs
  if (typeof recorderMs === 'number' && Number.isFinite(recorderMs) && recorderMs > 0) {
    return Math.round(recorderMs)
  }
  return 0
}
