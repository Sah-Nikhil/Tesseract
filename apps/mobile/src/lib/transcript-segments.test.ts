import { transcriptLines } from '@tesseract/shared'

import {
  contentParagraphs,
  parseSegmentsColumn,
  segmentsColumn,
  segmentsToStore,
  transcriptOfSegments,
  wholeMemoSegment,
} from './transcript-segments'

describe('v0_31_31 a memo transcript timings on the phone (ADR-0054)', () => {
  test('v0_31_31 whisper.rn centiseconds become milliseconds, texts trimmed, empties dropped', () => {
    const stored = segmentsToStore(
      [
        { text: ' Queue growth test.', t0: 0, t1: 184 },
        { text: '   ', t0: 184, t1: 190 },
        { text: ' Water  the fern.', t0: 190, t1: 320 },
      ],
      3.5,
    )
    expect(stored).toEqual([
      { startMs: 0, endMs: 1840, text: 'Queue growth test.' },
      { startMs: 1900, endMs: 3200, text: 'Water the fern.' },
    ])
    expect(transcriptOfSegments(stored)).toBe('Queue growth test. Water the fern.')
  })

  test('v0_31_31 a short window stamping past the audio is clamped, and times never go back', () => {
    const stored = segmentsToStore(
      [
        { text: 'one', t0: 300, t1: 250 },
        { text: 'two', t0: 200, t1: 1200 },
      ],
      5,
    )
    expect(stored).toEqual([
      { startMs: 3000, endMs: 3000, text: 'one' },
      { startMs: 3000, endMs: 5000, text: 'two' },
    ])
    // Unknown length: no cap.
    expect(segmentsToStore([{ text: 'a', t0: 0, t1: 900 }], null)[0].endMs).toBe(9000)
  })

  test('v0_31_31 the column is JSON or null, and a bad value reads as none', () => {
    const segs = [{ startMs: 0, endMs: 900, text: 'Water the fern.' }]
    expect(parseSegmentsColumn(segmentsColumn(segs))).toEqual(segs)
    expect(segmentsColumn([])).toBeNull()
    expect(segmentsColumn(null)).toBeNull()
    expect(parseSegmentsColumn(null)).toBeNull()
    expect(parseSegmentsColumn('[]')).toBeNull()
    expect(parseSegmentsColumn('not json')).toBeNull()
    expect(parseSegmentsColumn('[{"startMs":"0","endMs":1,"text":"x"}]')).toBeNull()
  })

  test('v0_31_31 paragraphs read from the content as the desktop reads them', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Water the ' }, { type: 'text', text: 'fern.', marks: [{ type: 'bold' }] }] },
        { type: 'paragraph', content: [] },
        { type: 'paragraph', content: [{ type: 'text', text: ' Then rest. ' }] },
      ],
    })
    expect(contentParagraphs(doc)).toEqual(['Water the fern.', 'Then rest.'])
    expect(contentParagraphs('plain words')).toEqual(['plain words'])
    expect(contentParagraphs(null)).toEqual([])
  })

  test('v0_31_31 what the phone stores draws as lines on its memo screen', () => {
    // The phone keeps whisper.rn's own joined text as the transcript; its stored segments
    // must still match it, or the screen would show paragraphs with nothing to tap.
    const kept = [
      { text: ' Queue growth test.', t0: 0, t1: 184 },
      { text: ' Water the fern.', t0: 184, t1: 320 },
    ]
    const transcript = kept.map((s) => s.text).join('').trim()
    const lines = transcriptLines([transcript], segmentsToStore(kept, 4))
    expect(lines?.map((l) => l.startMs)).toEqual([0, 1840])
  })
})

describe('v0_37 an engine without per-line times stores one whole-memo line', () => {
  test('v0_37 one line from 0 to the audio end, whitespace collapsed', () => {
    expect(wholeMemoSegment('  Hello there.\n  Second   part. ', 38.4)).toEqual([
      { startMs: 0, endMs: 38_400, text: 'Hello there. Second part.' },
    ])
    expect(transcriptOfSegments(wholeMemoSegment('a b', 2))).toBe('a b')
  })

  test('v0_37 empty text stores nothing; an unknown length ends at 0', () => {
    expect(wholeMemoSegment('   ', 10)).toEqual([])
    expect(segmentsColumn(wholeMemoSegment('', 10))).toBeNull()
    expect(wholeMemoSegment('x', null)).toEqual([{ startMs: 0, endMs: 0, text: 'x' }])
  })
})
