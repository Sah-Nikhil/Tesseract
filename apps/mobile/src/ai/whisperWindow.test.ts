import {
  audioCtxFor,
  audioSecondsOf,
  dropRepeatedSegments,
  FULL_WINDOW,
  isDraftWindow,
  MODEL_WINDOW_POSITIONS,
  POSITIONS_PER_SECOND,
  wavDurationSeconds,
  WINDOW_STEPS,
} from './whisperWindow'

// NOTE: no array destructuring / spread in this file (see pipelineTimings.test.ts).

/** A WAV header as the recorder writes it: RIFF, `fmt ` (16 kHz mono 16-bit), optional
 *  extra chunk, then `data` with the given length field. */
function wavHead(opts: { dataBytes: number; sampleRate?: number; channels?: number; extraChunk?: number }): Uint8Array {
  const sampleRate = opts.sampleRate ?? 16000
  const channels = opts.channels ?? 1
  const extra = opts.extraChunk ?? 0
  const bytes = new Uint8Array(12 + 24 + (extra > 0 ? 8 + extra + (extra % 2) : 0) + 8)
  const view = new DataView(bytes.buffer)
  const put = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = s.charCodeAt(i)
  }
  put(0, 'RIFF')
  view.setUint32(4, 0, true)
  put(8, 'WAVE')
  put(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  let pos = 36
  if (extra > 0) {
    put(pos, 'LIST')
    view.setUint32(pos + 4, extra, true)
    pos += 8 + extra + (extra % 2)
  }
  put(pos, 'data')
  view.setUint32(pos + 4, opts.dataBytes, true)
  return bytes
}

describe('v0_31_2 audioCtxFor', () => {
  it('gives a short memo the smallest window that fits it', () => {
    expect(audioCtxFor(2.3)).toBe(512)
    expect(audioCtxFor(9)).toBe(512)
    expect(audioCtxFor(9.01)).toBe(768)
    expect(audioCtxFor(14)).toBe(768)
  })

  it('gives anything longer, or unknown, the full window', () => {
    expect(audioCtxFor(14.01)).toBe(FULL_WINDOW)
    expect(audioCtxFor(90)).toBe(FULL_WINDOW)
    expect(audioCtxFor(null)).toBe(FULL_WINDOW)
    expect(audioCtxFor(0)).toBe(FULL_WINDOW)
    expect(audioCtxFor(Number.NaN)).toBe(FULL_WINDOW)
  })

  it('leaves at least a second spare in every window (audio past the end is cut)', () => {
    for (const step of WINDOW_STEPS) {
      expect(step[1] / POSITIONS_PER_SECOND).toBeGreaterThanOrEqual(step[0] + 1)
    }
  })
})

describe('v0_31_2 wavDurationSeconds', () => {
  it('reads the length from the data chunk and the byte rate', () => {
    // 3.5 s of 16 kHz mono 16-bit = 112,000 bytes.
    expect(wavDurationSeconds(wavHead({ dataBytes: 112_000 }), 44 + 112_000)).toBeCloseTo(3.5)
  })

  it('uses the byte rate, not an assumed 16 kHz mono', () => {
    const head = wavHead({ dataBytes: 441_000 * 4, sampleRate: 44_100, channels: 2 })
    expect(wavDurationSeconds(head, 44 + 441_000 * 4)).toBeCloseTo(10)
  })

  it('skips chunks between fmt and data', () => {
    const head = wavHead({ dataBytes: 320_000, extraChunk: 27 })
    expect(wavDurationSeconds(head, head.length + 320_000)).toBeCloseTo(10)
  })

  it('trusts the file size when the header was never finished', () => {
    expect(wavDurationSeconds(wavHead({ dataBytes: 0 }), 44 + 64_000)).toBeCloseTo(2)
    expect(wavDurationSeconds(wavHead({ dataBytes: 0xffffffff }), 44 + 64_000)).toBeCloseTo(2)
    // A length running past the end of the file is capped by what is there.
    expect(wavDurationSeconds(wavHead({ dataBytes: 10_000_000 }), 44 + 64_000)).toBeCloseTo(2)
  })

  it('refuses anything it cannot read, so the caller keeps the full window', () => {
    expect(wavDurationSeconds(new Uint8Array(0), 0)).toBeNull()
    const notWav = wavHead({ dataBytes: 100 })
    notWav[8] = 'X'.charCodeAt(0)
    expect(wavDurationSeconds(notWav, 200)).toBeNull()
    // `data` before any `fmt ` has no byte rate to divide by.
    const noFmt = new Uint8Array(20)
    const put = (at: number, s: string) => {
      for (let i = 0; i < 4; i++) noFmt[at + i] = s.charCodeAt(i)
    }
    put(0, 'RIFF')
    put(8, 'WAVE')
    put(12, 'data')
    expect(wavDurationSeconds(noFmt, 1000)).toBeNull()
  })
})

describe('v0_31_2 dropRepeatedSegments', () => {
  const seg = (text: string, t0: number) => ({ text, t0, t1: t0 + 100 })

  it('drops a segment that repeats the one before it', () => {
    const kept = dropRepeatedSegments([seg(' Buy oat milk on the way home.', 0), seg(' Buy oat milk on the way home.', 300)])
    expect(kept.length).toBe(1)
    expect(kept[0]?.t0).toBe(0)
  })

  it('ignores case and punctuation when comparing', () => {
    expect(dropRepeatedSegments([seg(' Call Sam.', 0), seg(' call sam', 200)]).length).toBe(1)
  })

  it('drops the whole transcript said again as one extra segment (seen on a real memo)', () => {
    const kept = dropRepeatedSegments([
      seg(' Pick up the dry cleaning.', 0),
      seg(' Then call the bank.', 300),
      seg(' Pick up the dry cleaning, then call the bank.', 680),
    ])
    expect(kept.map((s) => s.t0).join(',')).toBe('0,300')
  })

  it('keeps a line that only comes back later, and different lines', () => {
    const kept = dropRepeatedSegments([seg(' Yes.', 0), seg(' No.', 100), seg(' Yes.', 200)])
    expect(kept.length).toBe(3)
  })

  it('keeps empty segments and compares across them', () => {
    const kept = dropRepeatedSegments([seg(' Hello.', 0), seg('', 100), seg(' Hello.', 200)])
    expect(kept.map((s) => s.t0).join(',')).toBe('0,100')
  })

  it('leaves a clean transcript untouched', () => {
    const clean = [seg(' One.', 0), seg(' Two.', 100)]
    expect(dropRepeatedSegments(clean)).toEqual(clean)
  })
})

describe('v0_31_10 isDraftWindow', () => {
  it('marks a transcript made on a shortened window as a draft', () => {
    expect(isDraftWindow(512)).toBe(true)
    expect(isDraftWindow(768)).toBe(true)
    expect(isDraftWindow(MODEL_WINDOW_POSITIONS - 1)).toBe(true)
  })

  it('treats the full window, however it is spelled, as final', () => {
    expect(isDraftWindow(FULL_WINDOW)).toBe(false)
    expect(isDraftWindow(MODEL_WINDOW_POSITIONS)).toBe(false)
    expect(isDraftWindow(2000)).toBe(false)
    expect(isDraftWindow(-1)).toBe(false)
    expect(isDraftWindow(Number.NaN)).toBe(false)
  })

  it('agrees with audioCtxFor: every memo of 14 s or less is a draft, anything longer is not', () => {
    expect(isDraftWindow(audioCtxFor(5))).toBe(true)
    expect(isDraftWindow(audioCtxFor(14))).toBe(true)
    expect(isDraftWindow(audioCtxFor(14.01))).toBe(false)
    expect(isDraftWindow(audioCtxFor(null))).toBe(false)
  })
})

describe('v0_31_10 dropRepeatedSegments, any earlier segment', () => {
  const seg = (text: string, t0: number) => ({ text, t0, t1: t0 + 100 })

  it('drops the 2026-09-30 echo: a sentence said again after another one', () => {
    const kept = dropRepeatedSegments([
      seg(' Short chair test.', 0),
      seg(' Pick up the dry cleaning on Friday.', 150),
      seg(' Short chair test.', 420),
    ])
    expect(kept.map((s) => s.t0).join(',')).toBe('0,150')
  })

  it('compares normalised text, so case and punctuation do not hide an echo', () => {
    const kept = dropRepeatedSegments([seg(' Water the fern.', 0), seg(' Then the bins.', 100), seg(' water, the FERN', 200)])
    expect(kept.length).toBe(2)
  })

  it('keeps a one-word line that comes back', () => {
    const kept = dropRepeatedSegments([seg(' Yes.', 0), seg(' Pick up the dry cleaning.', 100), seg(' Yes.', 200)])
    expect(kept.length).toBe(3)
  })

  it('does not drop a segment that only shares words with an earlier one', () => {
    const kept = dropRepeatedSegments([seg(' Short chair test.', 0), seg(' Other thing.', 100), seg(' Short chair test two.', 200)])
    expect(kept.length).toBe(3)
  })
})

describe('v0_31_12 audioSecondsOf', () => {
  it('reports the real length of the WAV, not the last segment of a short window', () => {
    // 2026-09-30: a 7 s memo on the 10 s window, last segment stamped at 11 s.
    expect(audioSecondsOf(7.04, 1100)).toBe(7.04)
    expect(audioSecondsOf(7.04, undefined)).toBe(7.04)
  })

  it('falls back to the last segment, in centiseconds, when the WAV could not be read', () => {
    expect(audioSecondsOf(null, 1652)).toBe(16.52)
    expect(audioSecondsOf(0, 1652)).toBe(16.52)
    expect(audioSecondsOf(Number.NaN, 1652)).toBe(16.52)
  })

  it('is 0 when neither is known, which Diagnostics prints without a realtime factor', () => {
    expect(audioSecondsOf(null, undefined)).toBe(0)
    expect(audioSecondsOf(null, null)).toBe(0)
    expect(audioSecondsOf(null, Number.NaN)).toBe(0)
    expect(audioSecondsOf(-1, -5)).toBe(0)
  })
})
