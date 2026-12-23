// v0.40: a long memo is transcribed in pieces.
//
// transcribe.cpp reads a recording in one pass, so its memory grows by about 270 MB per minute of
// audio, for Nemotron and SraVaani alike: a 10-minute memo took 3.4 GB on an 8 GB phone. SraVaani
// also skips words in a long stretch when the voice changes. A memo over thirty seconds is therefore
// cut at its quietest moments and decoded piece after piece on one loaded model
// (`transcribeCppSpeech.ts`). Why these lengths: the desktop's file below.
//
// The rules and numbers are the desktop's (`pieces` and `join_replies` in
// `apps/desktop/src-tauri/src/ai/hindi_engine.rs`), so both devices cut a recording alike;
// `scripts/lib/mobile-memo-pieces.test.ts` fails when a number differs. Pure, no native imports:
// the files are `memoPieceFiles.ts`.

import type { TranscribeCppResult, TranscriptSegment } from './transcribeCppCore';

/** Longest piece, except the last one. */
export const MAX_PIECE_SECS = 20;
/** A stretch of at most this length is never cut: a short memo, or what is left of a long one. */
export const MAX_WHOLE_SECS = 30;
/** The stretch that must be quiet to cut in, longer than the gap inside a word. */
export const QUIET_MS = 300;
export const QUIET_STEP_MS = 50;

/** The only audio the module reads (`read_wav`, tcpp_core.cpp). */
export const PIECE_SAMPLE_RATE = 16_000;
const BYTES_PER_SAMPLE = 2;

/** Samples read and summed between two pauses: 4 s of audio, 128 KB. */
export const READ_SAMPLES = 4 * PIECE_SAMPLE_RATE;

/** Whether a recording is long enough to be cut. */
export function needsPieces(totalSamples: number, rate: number = PIECE_SAMPLE_RATE): boolean {
  return rate > 0 && totalSamples > MAX_WHOLE_SECS * rate;
}

/** The samples in which the piece starting at `start` may end: its last half. Null when the
 *  rest stays whole. */
export function cutRange(start: number, totalSamples: number, rate: number): { from: number; to: number } | null {
  if (!needsPieces(totalSamples - start, rate)) return null;
  const max = MAX_PIECE_SECS * rate;
  return { from: start + Math.floor(max / 2), to: start + max };
}

/**
 * Finds the cut in a range handed over in order, in blocks of any size: the middle of the
 * quietest `QUIET_MS`, the latest of equally quiet ones so pieces stay long.
 */
export function createCutFinder(from: number, rate: number): { push(samples: Int16Array): void; cut(): number } {
  const step = Math.max(1, Math.floor((QUIET_STEP_MS * rate) / 1000));
  const window = QUIET_MS / QUIET_STEP_MS;
  /** The energies of the last `window` steps. */
  const recent: number[] = [];
  let steps = 0;
  let sum = 0;
  let filled = 0;
  let best = 0;
  let bestEnergy = Number.POSITIVE_INFINITY;

  const endStep = (): void => {
    recent.push(sum);
    if (recent.length > window) recent.shift();
    steps += 1;
    sum = 0;
    filled = 0;
    if (recent.length < window) return;
    // Whole numbers far below 2^53: exact, so equally quiet stretches really compare equal.
    const energy = recent.reduce((a, b) => a + b, 0);
    if (energy <= bestEnergy) {
      best = steps - window;
      bestEnergy = energy;
    }
  };

  return {
    push(samples) {
      const n = samples.length;
      let i = 0;
      while (i < n) {
        const end = Math.min(n, i + step - filled);
        filled += end - i;
        // The one loop that runs per sample: locals only, for Hermes.
        let acc = 0;
        for (; i < end; i++) {
          const s = samples[i] as number;
          acc += s * s;
        }
        sum += acc;
        if (filled === step) endStep();
      }
    },
    // A last step that is not full is not counted, like the desktop's `chunks_exact`.
    cut: () => from + (best + window / 2) * step,
  };
}

/** A recording's samples, read a block at a time. */
export interface PieceAudio {
  readonly totalSamples: number;
  read(startSample: number, count: number): Int16Array;
}

/**
 * The end of the piece that starts at `start`. Reads `READ_SAMPLES` at a time and waits for
 * `pause` after each block, so the app stays responsive; `pause` may throw to stop.
 */
export async function findPieceEnd(
  audio: PieceAudio,
  start: number,
  pause: () => Promise<void>,
  rate: number = PIECE_SAMPLE_RATE,
): Promise<number> {
  const range = cutRange(start, audio.totalSamples, rate);
  if (!range) return audio.totalSamples;
  const finder = createCutFinder(range.from, rate);
  for (let at = range.from; at < range.to; at += READ_SAMPLES) {
    finder.push(audio.read(at, Math.min(READ_SAMPLES, range.to - at)));
    await pause();
  }
  return finder.cut();
}

// --- WAV ---

export interface PcmLayout {
  /** Offset of the first sample byte. */
  dataOffset: number;
  totalSamples: number;
}

/** More chunks than any recorder writes; stops a damaged file from being walked 8 bytes a time. */
const MAX_CHUNKS = 64;

const ascii = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));

/**
 * Where a WAV's samples are, by the module's own rules (`read_wav`): chunks are walked wherever
 * they lie (recorders add LIST chunks), and a `data` size of 0, 0xFFFFFFFF or past the end of the
 * file means "to the end of the file". Null for anything but 16 kHz mono 16-bit PCM: such a file
 * goes to the module whole, which says what is wrong with it.
 */
export function pcmLayout(read: (offset: number, length: number) => Uint8Array, fileSize: number): PcmLayout | null {
  const riff = read(0, 12);
  if (riff.length < 12 || ascii(riff, 0) !== 'RIFF' || ascii(riff, 8) !== 'WAVE') return null;
  let haveFormat = false;
  let pos = 12;
  for (let n = 0; n < MAX_CHUNKS && pos + 8 <= fileSize; n++) {
    const chunk = read(pos, 24);
    if (chunk.length < 8) return null;
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const id = ascii(chunk, 0);
    const size = view.getUint32(4, true);
    const body = pos + 8;
    if (id === 'fmt ') {
      if (size < 16 || chunk.length < 24) return null;
      const format = view.getUint16(8, true);
      if (format !== 1 && format !== 0xfffe) return null;
      if (view.getUint16(10, true) !== 1 || view.getUint32(12, true) !== PIECE_SAMPLE_RATE || view.getUint16(22, true) !== 16) return null;
      haveFormat = true;
    } else if (id === 'data') {
      if (!haveFormat) return null;
      const available = Math.max(0, fileSize - body);
      const bytes = size === 0 || size === 0xffffffff || size > available ? available : size;
      return { dataOffset: body, totalSamples: Math.floor(bytes / BYTES_PER_SAMPLE) };
    }
    pos = body + size + (size % 2);
  }
  return null;
}

/** The 44-byte header of a piece holding `samples` samples. */
export function pieceWavHeader(samples: number): Uint8Array {
  const bytes = samples * BYTES_PER_SAMPLE;
  const out = new Uint8Array(44);
  const view = new DataView(out.buffer);
  const tag = (at: number, s: string): void => out.set([...s].map((c) => c.charCodeAt(0)), at);
  tag(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, PIECE_SAMPLE_RATE, true);
  view.setUint32(28, PIECE_SAMPLE_RATE * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, bytes, true);
  return out;
}

// --- joining ---

export interface DecodedPiece {
  startSample: number;
  endSample: number;
  result: TranscribeCppResult;
}

const toMs = (sample: number): number => (sample * 1000) / PIECE_SAMPLE_RATE;

/**
 * One memo's result from its pieces, in order. Texts are joined by one space and empty ones
 * skipped; each line keeps its place in the whole recording and stays inside its own piece. A
 * piece that stopped early marks the whole memo `partial`. The native times are added up.
 */
export function joinPieces(pieces: readonly DecodedPiece[]): TranscribeCppResult {
  const first = pieces[0]?.result;
  if (!first) throw new Error('no pieces to join');
  const results = pieces.map((p) => p.result);
  const total = (pick: (r: TranscribeCppResult) => number): number => results.reduce((n, r) => n + pick(r), 0);
  const segments = pieces.flatMap(({ startSample, endSample, result }): TranscriptSegment[] => {
    const [start, end] = [toMs(startSample), toMs(endSample)];
    const text = result.transcript.trim();
    // Words without a line would make the lines disagree with the transcript, and the memo screen
    // then shows none (ADR-0054): such a piece is one line.
    if (result.segments.length === 0) return text ? [{ text, t0Ms: start, t1Ms: end }] : [];
    return result.segments.map((s) => ({
      text: s.text,
      t0Ms: Math.min(end, start + s.t0Ms),
      t1Ms: Math.min(end, start + s.t1Ms),
    }));
  });
  const computeMs = total((r) => r.timings.computeMs);
  const audioMs = total((r) => r.timings.audioMs);
  return {
    ...first,
    transcript: results.map((r) => r.transcript.trim()).filter(Boolean).join(' '),
    segments,
    // A silent piece reports 'none'; the memo has what its other pieces have.
    timestampKind: results.find((r) => r.timestampKind !== 'none')?.timestampKind ?? 'none',
    lineSource: results.find((r) => r.lineSource !== 'none')?.lineSource ?? 'none',
    timings: {
      computeMs,
      audioMs,
      melMs: total((r) => r.timings.melMs),
      encodeMs: total((r) => r.timings.encodeMs),
      decodeMs: total((r) => r.timings.decodeMs),
      rtf: audioMs > 0 ? computeMs / audioMs : 0,
    },
    languageIgnored: results.some((r) => r.languageIgnored),
    inputTooShort: results.every((r) => r.inputTooShort),
    partial: results.find((r) => r.partial !== null)?.partial ?? null,
  };
}
