import {
  chunkTranscript,
  joinSegmentTexts,
  mergeRegions,
  planVadChunks,
  VAD_CHUNK_POLICY,
  VAD_DETECT_OPTIONS,
  wavPcmLayout,
  type VadRegion,
} from './vadChunkPlan';

// Expected chunks were computed on the PC by the reference script itself
// (indicwhisper-hindi-ggml `scripts/vad_lines.py`: its `merge`, then its prev-end bounds and
// `int(a * SR)` / `round(a * 1000)`), 2026-12-06. The real clips' regions are the Silero
// v6.2.0 output of whisper.cpp's `whisper-vad-speech-segments -vsd 300` on each clip
// (centiseconds, as whisper.rn's `detectSpeech` returns them). Each chunk is
// [startSample, endSample, startMs, endMs].
type Case = { samples: number; vadCs: [number, number][]; chunks: [number, number, number, number][] };

// prettier-ignore
const RECORDED: Record<string, Case> = {
  'fleurs-hi-long-independent.wav': { samples: 1289920, vadCs: [[64, 589], [618, 1696], [1930, 2704], [2771, 2995], [3130, 4329], [4464, 5120], [5165, 5398], [5447, 5529], [5565, 5721], [5975, 7017], [7248, 7993]], chunks: [[7040, 271360, 440, 16960], [271360, 479200, 16960, 29950], [479200, 692640, 29950, 43290], [692640, 915360, 43290, 57210], [915360, 1122720, 57210, 70170], [1122720, 1282080, 70170, 80130]] },
  'fleurs-hi-0.wav': { samples: 149760, vadCs: [[163, 355], [391, 870]], chunks: [[22880, 142399, 1430, 8900]] },
  'fleurs-hi-2.wav': { samples: 106560, vadCs: [[39, 621]], chunks: [[3040, 102560, 190, 6410]] },
  'fleurs-hi-21.wav': { samples: 61440, vadCs: [[87, 323]], chunks: [[10719, 54880, 670, 3430]] },
  'fleurs-hi-23.wav': { samples: 169920, vadCs: [[131, 697], [743, 931]], chunks: [[17760, 152160, 1110, 9510]] },
  'fleurs-hi-27.wav': { samples: 141120, vadCs: [[48, 800]], chunks: [[4479, 131200, 280, 8200]] },
  'fleurs-hi-275.wav': { samples: 391680, vadCs: [[67, 1494], [1539, 1769], [1818, 2381]], chunks: [[7520, 283040, 470, 17690], [283040, 384159, 17690, 24010]] },
  'fleurs-hi-4.wav': { samples: 297600, vadCs: [[64, 1427], [1459, 1584], [1619, 1808]], chunks: [[7040, 292479, 440, 18280]] },
  'fleurs-hi-90.wav': { samples: 343680, vadCs: [[147, 1181], [1280, 2080]], chunks: [[20320, 188960, 1270, 11810], [188960, 336000, 11810, 21000]] },
  'fleurs-hi-multi-window.wav': { samples: 657280, vadCs: [[64, 1427], [1459, 1584], [1619, 1808], [2109, 3139], [3242, 4041]], chunks: [[7040, 289280, 440, 18080], [289280, 502240, 18080, 31390], [502240, 649760, 31390, 40610]] },
};

// prettier-ignore
const SYNTHETIC: Record<string, Case> = {
  // 0.5–18.9 s would be 18.4 s: over the 18 s cap, so the second region starts its own chunk.
  cap: { samples: 480000, vadCs: [[50, 1000], [1030, 1890], [1920, 2500]], chunks: [[4800, 160000, 300, 10000], [160000, 403200, 10000, 25200]] },
  startClamp: { samples: 160000, vadCs: [[10, 300], [350, 900]], chunks: [[0, 147200, 0, 9200]] },
  endClamp: { samples: 159500, vadCs: [[100, 400], [500, 995]], chunks: [[12800, 64000, 800, 4000], [64000, 159500, 4000, 9969]] },
  // One region longer than the cap stays whole (whisper.rn then decodes it as two windows).
  longRegion: { samples: 656000, vadCs: [[50, 4000]], chunks: [[4800, 643200, 300, 40200]] },
  // 2.8 - 2.0 is 0.7999… in floating point, so Python merges it; 4.81 - 4.0 is not under 0.8.
  gapEdge: { samples: 112000, vadCs: [[100, 200], [280, 400], [481, 600]], chunks: [[12800, 64000, 800, 4000], [64000, 99200, 4000, 6200]] },
  empty: { samples: 80000, vadCs: [], chunks: [] },
};

const regions = (cs: [number, number][]): VadRegion[] => cs.map(([t0, t1]) => ({ t0, t1 }));
const flat = (c: Case) =>
  planVadChunks(regions(c.vadCs), c.samples).map((p) => [p.startSample, p.endSample, p.startMs, p.endMs]);

describe('v0_37 VAD chunk planner (port of vad_lines.py)', () => {
  it.each(Object.keys(RECORDED))('v0_37 matches the PC reference on %s', (file) => {
    expect(flat(RECORDED[file])).toEqual(RECORDED[file].chunks);
  });

  it.each(Object.keys(SYNTHETIC))('v0_37 matches the PC reference on the %s case', (name) => {
    expect(flat(SYNTHETIC[name])).toEqual(SYNTHETIC[name].chunks);
  });

  it('v0_37 the 80 s clip gives one line per sentence, each starting where the last one ended', () => {
    const plan = planVadChunks(regions(RECORDED['fleurs-hi-long-independent.wav'].vadCs), 1289920);
    expect(plan).toHaveLength(6);
    for (let k = 1; k < plan.length; k++) {
      expect(plan[k].startSample).toBe(plan[k - 1].endSample);
      expect(plan[k].startMs).toBe(plan[k - 1].endMs);
    }
    for (const p of plan) expect(p.endMs - p.startMs).toBeLessThanOrEqual(18_000 + 200);
  });

  it('v0_37 the policy and VAD options are the PC run’s', () => {
    expect(VAD_CHUNK_POLICY).toEqual({ mergeGapS: 0.8, maxChunkS: 18, padS: 0.2 });
    expect(VAD_DETECT_OPTIONS.minSilenceDurationMs).toBe(300);
    expect('maxSpeechDurationS' in VAD_DETECT_OPTIONS).toBe(false);
  });

  it('v0_37 mergeRegions keeps a lone long region and never merges across the cap', () => {
    expect(mergeRegions([[0, 25]], 0.8, 18)).toEqual([[0, 25]]);
    expect(mergeRegions([[0, 10], [10.5, 18]], 0.8, 18)).toEqual([[0, 18]]);
    expect(mergeRegions([[0, 10], [10.5, 18.01]], 0.8, 18)).toEqual([[0, 10], [10.5, 18.01]]);
  });
});

describe('v0_37 VAD chunk text', () => {
  it('v0_37 a space goes between two segment texts only when neither side has one', () => {
    expect(joinSegmentTexts(['हम ने', 'उस को'])).toBe('हम ने उस को');
    expect(joinSegmentTexts([' हम ने ', 'उस'])).toBe('हम ने उस');
    expect(joinSegmentTexts(['हम', ' उस'])).toBe('हम उस');
    expect(joinSegmentTexts(['', 'उस', ''])).toBe('उस');
    expect(joinSegmentTexts([])).toBe('');
  });

  it('v0_37 the transcript is exactly the kept lines joined by single spaces (ADR-0054)', () => {
    const { lines, transcript } = chunkTranscript([
      { startMs: 440, endMs: 16960, text: ' पहली पंक्ति ' },
      { startMs: 16960, endMs: 29950, text: '   ' },
      { startMs: 29950, endMs: 43290, text: 'दूसरी' },
    ]);
    expect(lines).toEqual([
      { startMs: 440, endMs: 16960, text: 'पहली पंक्ति' },
      { startMs: 29950, endMs: 43290, text: 'दूसरी' },
    ]);
    expect(transcript).toBe('पहली पंक्ति दूसरी');
    expect(transcript).toBe(lines.map((l) => l.text).join(' '));
  });
});

describe('v0_37 WAV layout for chunk slicing', () => {
  function wav(chunks: [string, Uint8Array][]): Uint8Array {
    const parts: number[] = [...'RIFF'].map((c) => c.charCodeAt(0));
    parts.push(0, 0, 0, 0, ...[...'WAVE'].map((c) => c.charCodeAt(0)));
    for (const [id, body] of chunks) {
      parts.push(...[...id].map((c) => c.charCodeAt(0)));
      const n = body.length;
      parts.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff, ...body);
      if (n % 2) parts.push(0);
    }
    return Uint8Array.from(parts);
  }
  const fmt = (channels: number, rate: number, bits: number) => {
    const b = new Uint8Array(16);
    const v = new DataView(b.buffer);
    v.setUint16(0, 1, true);
    v.setUint16(2, channels, true);
    v.setUint32(4, rate, true);
    v.setUint32(8, (rate * channels * bits) / 8, true);
    v.setUint16(12, (channels * bits) / 8, true);
    v.setUint16(14, bits, true);
    return b;
  };

  it('v0_37 finds the samples after a LIST chunk with an odd length', () => {
    const head = wav([['fmt ', fmt(1, 16000, 16)], ['LIST', new Uint8Array(5)], ['data', new Uint8Array(8)]]);
    expect(wavPcmLayout(head, head.length)).toEqual({
      dataOffset: 12 + 24 + 14 + 8,
      dataBytes: 8,
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
    });
  });

  it('v0_37 a data size past the file end means to the end of the file', () => {
    const head = wav([['fmt ', fmt(1, 16000, 16)], ['data', new Uint8Array(8)]]);
    expect(wavPcmLayout(head, head.length - 4)?.dataBytes).toBe(4);
  });

  it('v0_37 not a WAV, or data before fmt, reads as null', () => {
    expect(wavPcmLayout(new Uint8Array(40), 40)).toBeNull();
    const head = wav([['data', new Uint8Array(4)], ['fmt ', fmt(1, 16000, 16)]]);
    expect(wavPcmLayout(head, head.length)).toBeNull();
  });
});
