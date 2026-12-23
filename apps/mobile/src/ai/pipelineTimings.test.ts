import {
  appendTiming,
  desktopTranscriptTiming,
  isTimedStep,
  formatMs,
  formatTimingLine,
  memoTotalMs,
  realtimeFactor,
  totalMs,
  type PipelineTiming,
} from './pipelineTimings'

// NOTE: no array destructuring / spread in this file — bun's flattened node_modules
// doesn't hoist @babel/runtime into apps/mobile, so the helpers babel emits for those
// constructs fail the whole suite at import (see apps/mobile/CLAUDE.md).

function transcribe(over?: Partial<PipelineTiming>): PipelineTiming {
  const base: PipelineTiming = {
    memoId: 'memo-1',
    step: 'transcribe',
    finishedAt: 1000,
    loadMs: 12_000,
    computeMs: 96_000,
    detail: { audioSeconds: 90, transcriptChars: 412 },
  }
  return Object.assign(base, over) as PipelineTiming
}

function mold(over?: Partial<PipelineTiming>): PipelineTiming {
  const base: PipelineTiming = {
    memoId: 'memo-1',
    step: 'mold',
    finishedAt: 2000,
    loadMs: 31_000,
    computeMs: 68_000,
    detail: {
      promptTokens: 486,
      predictedTokens: 213,
      tokensPerSecond: 3.13,
      hitPredictLimit: false,
      sawThinkBlock: false,
      outputChars: 240,
    },
  }
  return Object.assign(base, over) as PipelineTiming
}

describe('v0_21_2 formatMs', () => {
  it('uses one decimal of seconds under a minute', () => {
    expect(formatMs(12_400)).toBe('12.4s')
    expect(formatMs(0)).toBe('0.0s')
  })

  it('switches to minutes and zero-padded seconds at a minute', () => {
    expect(formatMs(60_000)).toBe('1m 00s')
    expect(formatMs(312_000)).toBe('5m 12s')
  })

  it('renders an em dash for a nonsensical duration', () => {
    expect(formatMs(-1)).toBe('—')
    expect(formatMs(Number.NaN)).toBe('—')
  })
})

describe('v0_21_2 realtimeFactor', () => {
  it('is above 1 when transcription beat the recording length', () => {
    expect(realtimeFactor(90, 45_000)).toBe(2)
  })

  it('is below 1 when transcription was slower than realtime', () => {
    expect(realtimeFactor(90, 180_000)).toBe(0.5)
  })

  it('is 0 rather than Infinity when there is nothing to divide by', () => {
    expect(realtimeFactor(90, 0)).toBe(0)
    expect(realtimeFactor(0, 45_000)).toBe(0)
  })
})

describe('v0_21_2 appendTiming', () => {
  it('puts the newest record first', () => {
    const list = appendTiming(appendTiming([], transcribe()), mold())
    expect(list.length).toBe(2)
    expect(list[0]?.step).toBe('mold')
    expect(list[1]?.step).toBe('transcribe')
  })

  it('drops the oldest record past the cap', () => {
    let list: readonly PipelineTiming[] = []
    for (const n of [1, 2, 3, 4]) {
      list = appendTiming(list, transcribe({ finishedAt: n }), 2)
    }
    expect(list.length).toBe(2)
    expect(list[0]?.finishedAt).toBe(4)
    expect(list[1]?.finishedAt).toBe(3)
  })

  it('does not mutate the list it was given', () => {
    const original: readonly PipelineTiming[] = [transcribe()]
    appendTiming(original, mold())
    expect(original.length).toBe(1)
  })
})

describe('v0_21_2 totalMs / memoTotalMs', () => {
  it('adds load and compute for one step', () => {
    expect(totalMs(transcribe())).toBe(108_000)
  })

  it('sums every step of one memo — the wall-clock number a user feels', () => {
    const list = [mold(), transcribe()]
    expect(memoTotalMs(list, 'memo-1')).toBe(207_000)
  })

  it('ignores steps belonging to other memos', () => {
    const list = [mold(), transcribe({ memoId: 'memo-2' })]
    expect(memoTotalMs(list, 'memo-1')).toBe(99_000)
  })
})

describe('v0_37 formatTimingLine shows an engine fallback and a cut-short decode', () => {
  test('v0_37 the line names the failed model and its error, and says when a decode stopped early', () => {
    const line = formatTimingLine(
      transcribe({
        detail: { audioSeconds: 20, transcriptChars: 100, modelId: 'whisper-small-q5_1', fellBackFrom: 'tc-nemotron', engineError: 'bad args', partial: true },
      }),
    )
    expect(line).toContain('ENGINE ERROR in tc-nemotron, fell back: bad args')
    expect(line).toContain('stopped early')
    expect(formatTimingLine(transcribe())).not.toContain('ENGINE ERROR')
  })

  test('v0_40 the line says when a long memo was decoded in pieces', () => {
    expect(formatTimingLine(transcribe({ detail: { audioSeconds: 1200, transcriptChars: 100, pieces: 13 } }))).toContain(' · 13 pieces')
    expect(formatTimingLine(transcribe())).not.toContain('pieces')
  })

  test('v0_37_1 the line says when a memo was decoded again in its language', () => {
    const line = formatTimingLine(
      transcribe({ detail: { audioSeconds: 20, transcriptChars: 100, redecodedIn: 'hi', languageIgnored: true } }),
    )
    expect(line).toContain('decoded again in hi')
    expect(line).toContain('language hint rejected')
    expect(formatTimingLine(transcribe())).not.toContain('decoded again')
  })
})

describe('v0_21_2 formatTimingLine', () => {
  it('reports realtime factor and transcript size for a transcribe step', () => {
    const line = formatTimingLine(transcribe())
    expect(line).toContain('transcribe · load 12.0s · compute 1m 36s · total 1m 48s')
    expect(line).toContain('90s audio (0.94× realtime)')
    expect(line).toContain('412 chars')
  })

  it('v0_31_2 names a short window and dropped repeats, and stays quiet on a full window', () => {
    const short = formatTimingLine(
      transcribe({ detail: { audioSeconds: 3, transcriptChars: 40, audioCtx: 512, droppedRepeats: 1 } }),
    )
    expect(short).toContain('40 chars · 10s window · 1 repeat dropped')
    const full = formatTimingLine(transcribe({ detail: { audioSeconds: 90, transcriptChars: 412, audioCtx: 0, droppedRepeats: 0 } }))
    expect(full).not.toContain('window')
    expect(full).not.toContain('dropped')
    // A record saved before v0.31.2 has neither field.
    expect(formatTimingLine(transcribe())).toContain('412 chars')
  })

  it('reports token counts and rate for a mold step', () => {
    const line = formatTimingLine(mold())
    expect(line).toContain('486→213 tok @ 3.1 tok/s')
  })

  it('stays quiet about flags that did not fire', () => {
    const line = formatTimingLine(mold())
    expect(line).not.toContain('LEAKED')
    expect(line).not.toContain('n_predict')
  })

  it('calls out a leaked think block — the whole reason the flag exists', () => {
    const leaked = mold({
      detail: {
        promptTokens: 486,
        predictedTokens: 256,
        tokensPerSecond: 3.1,
        hitPredictLimit: true,
        sawThinkBlock: true,
        outputChars: 1400,
      },
    })
    const line = formatTimingLine(leaked)
    expect(line).toContain('<think> LEAKED')
    expect(line).toContain('hit n_predict limit')
  })
})

describe('v0_31_10 desktop transcript line', () => {
  it('v0_31_10 says how many words the desktop changed, and when it changed none', () => {
    expect(formatTimingLine(desktopTranscriptTiming('memo-1', 3, 5000))).toBe('desktop transcript · 3 words changed')
    expect(formatTimingLine(desktopTranscriptTiming('memo-1', 1, 5000))).toBe('desktop transcript · 1 word changed')
    expect(formatTimingLine(desktopTranscriptTiming('memo-1', 0, 5000))).toBe('desktop transcript · unchanged')
  })

  it('v0_31_10 adds nothing to the memo s time and is not a timed step', () => {
    const list = [desktopTranscriptTiming('memo-1', 3, 5000), mold(), transcribe()]
    expect(memoTotalMs(list, 'memo-1')).toBe(207_000)
    expect(isTimedStep(list[0] as PipelineTiming)).toBe(false)
    expect(isTimedStep(mold())).toBe(true)
  })
})
