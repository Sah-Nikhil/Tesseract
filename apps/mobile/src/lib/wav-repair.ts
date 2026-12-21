// v0.37 (ADR-0058): completing the header of a recording the app was killed in the middle of.
//
// @siteed/audio-studio 3.2.1 writes its WAV with a fixed 44-byte header whose RIFF size and
// `data` size are 0 "to be updated later" (`AudioFileHandler.writeWavHeader`); only the stop
// path rewrites them from the file length (`updateWavHeader`). A process killed mid-recording
// leaves the samples on disk with both sizes still 0, and a reader that trusts the `data` size
// sees no samples at all.
//
// What happens to such a recording is the 2026-12-12 amendment (`lib/recording-interrupt.ts`,
// `lib/recorder-session.ts`): it waits on the Stream as interrupted, or is discarded when the
// user ended the app. These are the header's pure rules, used by both.

/** audio-studio's header: RIFF/WAVE, a 16-byte `fmt ` chunk at 12, `data` at 36. */
export const AUDIO_STUDIO_HEADER_BYTES = 44;

/** Largest `data` size a RIFF header can state: its RIFF size (36 more) must fit a u32. */
export const MAX_WAV_DATA_BYTES = 0xffffffff - 36;

/** A cut-off part shorter than this is not kept (the orphan rule, `MIN_ORPHAN_KEEP_MS`). */
export const MIN_RESCUE_MS = 1000;

export interface WavRepairPlan {
  /** Whether the stored sizes differ from what the file length says. */
  needsRepair: boolean;
  /** RIFF chunk size (offset 4): 36 + `dataSize`. */
  riffSize: number;
  /** `data` chunk size (offset 40): the whole frames after the header. */
  dataSize: number;
  durationMs: number;
}

function ascii(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);
}

/**
 * What the header of an audio-studio WAV should say, from its first 44 bytes and the file's
 * length; null when the header is not that layout (some other WAV: left alone), or when the
 * samples are more than a RIFF header can state (`MAX_WAV_DATA_BYTES`: `le32` would write a
 * wrapped size, so such a file is kept untouched). The `data` size is the whole frames
 * (`blockAlign`) after the header, so a write cut mid-sample does not leave half a sample in
 * the stream.
 */
export function planWavRepair(head: Uint8Array, fileSize: number): WavRepairPlan | null {
  if (head.length < AUDIO_STUDIO_HEADER_BYTES || fileSize < AUDIO_STUDIO_HEADER_BYTES) return null;
  if (ascii(head, 0) !== 'RIFF' || ascii(head, 8) !== 'WAVE' || ascii(head, 12) !== 'fmt ' || ascii(head, 36) !== 'data') {
    return null;
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1) return null;
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  if (byteRate <= 0 || blockAlign <= 0) return null;
  const dataSize = Math.floor((fileSize - AUDIO_STUDIO_HEADER_BYTES) / blockAlign) * blockAlign;
  if (dataSize > MAX_WAV_DATA_BYTES) return null;
  const riffSize = 36 + dataSize;
  const needsRepair = view.getUint32(4, true) !== riffSize || view.getUint32(40, true) !== dataSize;
  return { needsRepair, riffSize, dataSize, durationMs: Math.round((dataSize / byteRate) * 1000) };
}

/** A little-endian u32, as the header stores it. */
export function le32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, true);
  return out;
}

/** The plan applied to a copy of the header (for tests and for writing the 44 bytes back). */
export function repairedHeader(head: Uint8Array, plan: WavRepairPlan): Uint8Array {
  const out = head.slice(0, AUDIO_STUDIO_HEADER_BYTES);
  out.set(le32(plan.riffSize), 4);
  out.set(le32(plan.dataSize), 40);
  return out;
}

/** v0.37 (review of 2026-12-09, N4): when a cut-off recording started, for a leftover named
 *  `recording_<epoch ms>_<uuid>.wav`, so its memo is dated then, not when it was found. */
export function recordedAtFromName(name: string): number | null {
  const m = /^recording_(\d+)_/.exec(name);
  const ms = m ? Number(m[1]) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** v0.37 (review of 2026-12-09, S3): the content type a memo's audio file is uploaded with,
 *  from its extension. An interrupted recording's audio is its WAV, which the desktop stores as
 *  `attachments/<id>.wav` (the extension comes from the type) and decodes as WAV. Anything else
 *  keeps `audio/m4a`, the type every recording was uploaded with before: audio-studio's AAC copy
 *  is an M4A container (`preferRawStream` is never set). */
export function audioMimeForPath(path: string): string {
  return path.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/m4a';
}
