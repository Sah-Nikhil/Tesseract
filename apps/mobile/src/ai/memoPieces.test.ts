import {
  createCutFinder,
  cutRange,
  findPieceEnd,
  joinPieces,
  MAX_PIECE_SECS,
  MAX_WHOLE_SECS,
  pcmLayout,
  pieceWavHeader,
  type PieceAudio,
} from './memoPieces';
import type { TranscribeCppResult } from './transcribeCppCore';

// The first three cases are the desktop's (`v0_40_…` in `ai/hindi_engine.rs`), at its 1,000
// samples a second: a sample is a millisecond.
const RATE = 1000;

/** `secs` of loud sound with silence at each `[from, to)`, in milliseconds. */
function sound(secs: number, quiet: [number, number][] = []): Int16Array {
  const v = new Int16Array(secs * RATE).fill(16_384);
  for (const [from, to] of quiet) v.fill(0, from, to);
  return v;
}

async function pieces(samples: Int16Array, pause: () => Promise<void> = () => Promise.resolve()): Promise<[number, number][]> {
  const audio: PieceAudio = { totalSamples: samples.length, read: (at, n) => samples.subarray(at, at + n) };
  const out: [number, number][] = [];
  let start = 0;
  do {
    const end = await findPieceEnd(audio, start, pause, RATE);
    out.push([start, end]);
    start = end;
  } while (start < samples.length);
  return out;
}

describe('v0_40 where a long memo is cut', () => {
  test('v0_40 a memo of thirty seconds is one piece', async () => {
    expect(await pieces(sound(30))).toEqual([[0, 30_000]]);
    expect(await pieces(new Int16Array(0))).toEqual([[0, 0]]);
    expect(cutRange(0, 9, 0)).toBeNull();
  });

  test('v0_40 a long memo is cut in its pauses', async () => {
    // Pauses at 5 s (too early to use), 15 s and 30 s; the last 20 s stay whole.
    const cuts = await pieces(sound(50, [[5_000, 5_600], [15_000, 15_600], [30_000, 30_600]]));
    expect(cuts).toHaveLength(3);
    // The latest quiet 300 ms of each pause, cut in its middle.
    expect(cuts.map(([, end]) => end)).toEqual([15_450, 30_450, 50_000]);
  });

  test('v0_40 a pause in the first half is never used, however quiet', async () => {
    const v = sound(40, [[5_000, 5_600]]);
    v.fill(200, 15_000, 15_300);
    expect(await pieces(v)).toEqual([[0, 15_150], [15_150, 40_000]]);
  });

  test('v0_40 pieces cover every sample once and stay in bounds', async () => {
    for (const secs of [31, 32, 41, 49, 121, 600, 1710]) {
      const cuts = await pieces(sound(secs));
      expect([cuts[0]?.[0], cuts[cuts.length - 1]?.[1]]).toEqual([0, secs * RATE]);
      cuts.forEach(([start, end], i) => {
        if (i > 0) expect(start).toBe(cuts[i - 1]?.[1]);
        expect(end - start).toBeLessThanOrEqual((i === cuts.length - 1 ? MAX_WHOLE_SECS : MAX_PIECE_SECS) * RATE);
        expect(end - start).toBeGreaterThanOrEqual((MAX_PIECE_SECS / 2) * RATE);
      });
    }
  });

  test('v0_40 the quietest moment wins over a louder pause, whatever the block size', () => {
    const v = new Int16Array(5000).fill(9000);
    v.fill(500, 1000, 1400);
    v.fill(400, 3000, 3300);
    for (const block of [1, 7, 50, 333, 5000]) {
      const finder = createCutFinder(100, RATE);
      for (let at = 0; at < v.length; at += block) finder.push(v.subarray(at, at + block));
      expect(finder.cut()).toBe(100 + 3150);
    }
  });

  test('v0_40 the search waits between blocks and stops when the wait throws', async () => {
    let waits = 0;
    const stop = () => {
      waits += 1;
      return Promise.reject(new Error('stopped'));
    };
    await expect(pieces(sound(300), stop)).rejects.toThrow('stopped');
    expect(waits).toBe(1);
  });
});

// --- WAV headers ---

const chunk = (id: string, body: Uint8Array, declared = body.length): number[] => [
  ...[...id].map((c) => c.charCodeAt(0)),
  declared & 255, (declared >>> 8) & 255, (declared >>> 16) & 255, (declared >>> 24) & 255,
  ...body,
  ...(body.length % 2 ? [0] : []),
];
const fmt = (over: { channels?: number; rate?: number; bits?: number } = {}): Uint8Array => {
  const v = new DataView(new ArrayBuffer(16));
  v.setUint16(0, 1, true);
  v.setUint16(2, over.channels ?? 1, true);
  v.setUint32(4, over.rate ?? 16_000, true);
  v.setUint16(14, over.bits ?? 16, true);
  return new Uint8Array(v.buffer);
};
const wav = (...chunks: number[][]): Uint8Array => new Uint8Array([...chunk('RIFF', new Uint8Array(0)), ...[...'WAVE'].map((c) => c.charCodeAt(0)), ...chunks.flat()]);
const layoutOf = (file: Uint8Array) => pcmLayout((at, n) => file.slice(at, at + n), file.length);
const samples = new Uint8Array(20);

describe('v0_40 reading a recording and writing a piece', () => {
  test('v0_40 the samples are found behind other chunks, odd or larger than any head read', () => {
    expect(layoutOf(wav(chunk('fmt ', fmt()), chunk('data', samples)))).toEqual({ dataOffset: 44, totalSamples: 10 });
    const list = wav(chunk('fmt ', fmt()), chunk('LIST', new Uint8Array(9001)), chunk('data', samples), chunk('id3 ', samples));
    expect(layoutOf(list)).toEqual({ dataOffset: 44 + 8 + 9002, totalSamples: 10 });
  });

  test('v0_40 a size that was never filled in, or is too large, means to the end of the file', () => {
    for (const declared of [0, 0xffffffff, 5000]) {
      expect(layoutOf(wav(chunk('fmt ', fmt()), chunk('data', samples, declared)))?.totalSamples).toBe(10);
    }
  });

  test('v0_40 anything the module does not read is left to the module', () => {
    for (const over of [{ channels: 2 }, { rate: 44_100 }, { bits: 8 }]) {
      expect(layoutOf(wav(chunk('fmt ', fmt(over)), chunk('data', samples)))).toBeNull();
    }
    expect(layoutOf(wav(chunk('data', samples)))).toBeNull();
    expect(layoutOf(new Uint8Array(4))).toBeNull();
    // A damaged file is given up on, not walked to its end.
    let reads = 0;
    const zeros = wav().length;
    expect(pcmLayout((at, n) => (reads++, at === 0 ? wav() : new Uint8Array(n)), zeros + 50_000_000)).toBeNull();
    expect(reads).toBeLessThan(100);
  });

  test('v0_40 a piece is a WAV this reads back', () => {
    const header = pieceWavHeader(10);
    expect(layoutOf(new Uint8Array([...header, ...samples]))).toEqual({ dataOffset: 44, totalSamples: 10 });
    expect(new DataView(header.buffer).getUint32(4, true)).toBe(36 + 20);
  });
});

// --- joining ---

const decoded = (over: Partial<TranscribeCppResult> = {}): TranscribeCppResult => ({
  transcript: '',
  segments: [],
  timestampKind: 'none',
  lineSource: 'none',
  timings: { computeMs: 100, audioMs: 1000, melMs: 1, encodeMs: 2, decodeMs: 3, rtf: 0.1 },
  languageIgnored: false,
  inputTooShort: false,
  partial: null,
  arch: 'parakeet',
  threads: 4,
  ...over,
});
const at = (startSec: number, endSec: number, result: TranscribeCppResult) => ({ startSample: startSec * 16_000, endSample: endSec * 16_000, result });

describe('v0_40 one memo from its pieces', () => {
  test('v0_40 joined pieces keep their words and times', () => {
    const said = (text: string, t0Ms: number, t1Ms: number) =>
      decoded({ transcript: ` ${text} `, segments: [{ text, t0Ms, t1Ms }], timestampKind: 'word', lineSource: 'words' });
    const joined = joinPieces([at(0, 100.5, decoded()), at(100.5, 200.25, said('मैं थक', 500, 3000)), at(200.25, 260, said('गया हूँ', 1000, 90_000))]);
    expect(joined.transcript).toBe('मैं थक गया हूँ');
    expect(joined.segments).toEqual([
      { text: 'मैं थक', t0Ms: 101_000, t1Ms: 103_500 },
      { text: 'गया हूँ', t0Ms: 201_250, t1Ms: 260_000 }, // never past its piece
    ]);
    expect(joined).toMatchObject({ timestampKind: 'word', lineSource: 'words', partial: null, languageIgnored: false, inputTooShort: false });
    expect(joined.timings).toEqual({ computeMs: 300, audioMs: 3000, melMs: 3, encodeMs: 6, decodeMs: 9, rtf: 0.1 });
  });

  test('v0_40 one piece that stopped early or ignored the hint marks the memo', () => {
    const joined = joinPieces([at(0, 60, decoded({ inputTooShort: true })), at(60, 120, decoded({ partial: 'repetition', languageIgnored: true })), at(120, 150, decoded())]);
    expect(joined).toMatchObject({ partial: 'repetition', languageIgnored: true, inputTooShort: false });
  });

  test('v0_40 words without a line get one, so the lines still say the transcript', () => {
    const joined = joinPieces([at(0, 60, decoded({ transcript: 'one' })), at(60, 90, decoded({ transcript: 'two', segments: [{ text: 'two', t0Ms: 5, t1Ms: 9 }] }))]);
    expect(joined.segments.map((s) => s.text).join(' ')).toBe(joined.transcript);
    expect(joined.segments[0]).toEqual({ text: 'one', t0Ms: 0, t1Ms: 60_000 });
  });
});
