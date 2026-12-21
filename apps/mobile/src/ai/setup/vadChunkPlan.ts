// One-tap AI setup, lab only: where to cut a clip for the `whisper.rn/whisper-vadchunk` engine
// (`labEngines.ts`). Pure, so jest can pin it against the PC reference.
//
// Why chunk at all: some Hindi Whisper fine-tunes (IndicWhisper, Zindagi) were trained with
// `<|notimestamps|>`. Decoded with timestamps they emit garbage; decoded without them,
// whisper.cpp stops each 30 s window after 220 tokens and then jumps a full 30 s, so a dense
// Hindi window with more than about 20 s of speech loses its tail. Cutting the audio at pauses
// into pieces of at most about 18 s, and transcribing each piece on its own, avoids both, and
// each piece becomes one transcript line with real start and end times (ADR-0054: tap-to-play
// lines whose texts, joined by single spaces, are exactly the transcript).
//
// This is a port of `scripts/vad_lines.py` in the IndicWhisper GGML conversion workspace
// (REPORT.md §4f), with its defaults: merge speech regions less than 0.8 s apart, up to 18 s per
// chunk, 0.2 s of padding at the clip's two ends, and the "prev-end" cut rule. The tests pin the
// output to what that script computed on the same VAD regions.

export const VAD_CHUNK_SAMPLE_RATE = 16_000;

/** Silero VAD options for `WhisperVadContext.detectSpeech`, equal to what the PC reference ran
 *  (`whisper-vad-speech-segments -vsd 300`, every other option at whisper.cpp's default).
 *  `maxSpeechDurationS` is left out on purpose: whisper.rn's native default is whisper.cpp's
 *  (FLT_MAX, no forced split), as on PC; its TypeScript doc comment saying 30 is wrong. */
export const VAD_DETECT_OPTIONS = {
  threshold: 0.5,
  minSpeechDurationMs: 250,
  minSilenceDurationMs: 300,
  speechPadMs: 30,
  samplesOverlap: 0.1,
} as const;

export interface VadChunkPolicy {
  /** Speech regions closer than this (seconds) are merged into one chunk… */
  mergeGapS: number;
  /** …as long as the merged chunk stays at most this long (seconds). */
  maxChunkS: number;
  /** Extra audio (seconds) before the first chunk and after the last, clamped to the clip. */
  padS: number;
}

export const VAD_CHUNK_POLICY: VadChunkPolicy = { mergeGapS: 0.8, maxChunkS: 18, padS: 0.2 };

/** A speech region as whisper.rn's VAD returns it: centiseconds. */
export interface VadRegion {
  t0: number;
  t1: number;
}

export interface PlannedChunk {
  /** Sample range to transcribe, [startSample, endSample), at 16 kHz. */
  startSample: number;
  endSample: number;
  /** The line's times, rounded to whole milliseconds. */
  startMs: number;
  endMs: number;
}

/** Python's `round()` (half to even), so the times match the PC reference exactly. */
function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Neighbouring regions closer than `gap` seconds become one chunk, up to `maxLen` seconds
 *  (`merge` in vad_lines.py). A single region longer than `maxLen` stays whole. */
export function mergeRegions(
  regions: readonly (readonly [number, number])[],
  gap: number,
  maxLen: number,
): [number, number][] {
  const chunks: [number, number][] = [];
  for (const [s, e] of regions) {
    const last = chunks[chunks.length - 1];
    if (last && s - last[1] < gap && e - last[0] <= maxLen) {
      last[1] = e;
    } else {
      chunks.push([s, e]);
    }
  }
  return chunks;
}

/**
 * The pieces to transcribe. The cut rule matters: each piece after the first starts exactly
 * where the previous piece's speech ends, so it carries the whole pause before its own speech.
 * Cutting just before the next detected speech, or in the middle of the pause, clipped a word's
 * onset (VAD reports speech a little late) and the model hallucinated the rest of the piece
 * (fleurs-hi-275 on PC). The first piece starts `padS` before its speech and the last ends `padS`
 * after it, clamped to the clip. No speech at all gives no pieces.
 */
export function planVadChunks(
  regions: readonly VadRegion[],
  totalSamples: number,
  policy: VadChunkPolicy = VAD_CHUNK_POLICY,
): PlannedChunk[] {
  const sr = VAD_CHUNK_SAMPLE_RATE;
  const total = totalSamples / sr;
  const seconds = regions.map((r) => [r.t0 / 100, r.t1 / 100] as const);
  const chunks = mergeRegions(seconds, policy.mergeGapS, policy.maxChunkS);
  return chunks.map(([s, e], k) => {
    const a = k === 0 ? Math.max(0, s - policy.padS) : chunks[k - 1][1];
    const b = k === chunks.length - 1 ? Math.min(total, e + policy.padS) : e;
    return {
      startSample: Math.trunc(a * sr),
      endSample: Math.trunc(b * sr),
      startMs: roundHalfEven(a * 1000),
      endMs: roundHalfEven(b * 1000),
    };
  });
}

/** One chunk's text from whisper.rn's segments. A chunk over 30 s decodes as several windows,
 *  and a segment that starts a new window often has no leading space, so plain concatenation
 *  glued two words together: a space goes between two texts when neither side has one. */
export function joinSegmentTexts(texts: readonly string[]): string {
  let out = '';
  for (const text of texts) {
    if (out && text && !/\s$/.test(out) && !/^\s/.test(text)) out += ' ';
    out += text;
  }
  return out.trim();
}

export interface ChunkLine {
  startMs: number;
  endMs: number;
  text: string;
}

/** The transcript lines: chunks that came out empty are dropped (as on PC), and the transcript
 *  is the lines' texts joined by single spaces, the ADR-0054 invariant. */
export function chunkTranscript(lines: readonly ChunkLine[]): { lines: ChunkLine[]; transcript: string } {
  const kept = lines
    .map((l) => ({ startMs: l.startMs, endMs: l.endMs, text: l.text.trim() }))
    .filter((l) => l.text.length > 0);
  return { lines: kept, transcript: kept.map((l) => l.text).join(' ') };
}

export interface WavPcmLayout {
  /** Byte offset of the first sample. */
  dataOffset: number;
  /** Bytes of sample data (clamped to the file). */
  dataBytes: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

function ascii(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/** Where a WAV's samples are, from its first bytes (the `fmt ` and `data` chunks); null when the
 *  head isn't a WAV this reads. A `data` size of 0 or 0xFFFFFFFF (a streamed file) or one past
 *  the end of the file means "to the end of the file". */
export function wavPcmLayout(head: Uint8Array, fileSize: number): WavPcmLayout | null {
  if (head.length < 12 || ascii(head, 0) !== 'RIFF' || ascii(head, 8) !== 'WAVE') return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let fmt: { channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let pos = 12;
  while (pos + 8 <= head.length) {
    const id = ascii(head, pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ') {
      if (body + 16 > head.length) return null;
      fmt = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      if (!fmt) return null;
      const available = Math.max(0, fileSize - body);
      const dataBytes = size === 0 || size === 0xffffffff || size > available ? available : size;
      return {
        dataOffset: body,
        dataBytes,
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bitsPerSample,
      };
    }
    pos = body + size + (size % 2);
  }
  return null;
}
