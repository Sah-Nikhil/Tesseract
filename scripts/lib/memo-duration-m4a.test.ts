// v0.31.17: a recorded memo is saved with its m4a's own length (`mvhd`), read by
// `apps/mobile/src/lib/memo-duration.ts`. The jest tests there build their own boxes,
// which can't catch a parser that only understands the boxes it was written against,
// so this one reads real m4a files: the committed fixtures the desktop's audio tests
// use (2.000 s each by ffprobe), read here only.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mp4DurationMs } from '../../apps/mobile/src/lib/memo-duration'

const FIXTURES = join(import.meta.dir, '..', '..', 'apps', 'desktop', 'src-tauri', 'fixtures', 'audio')

function durationOfFile(name: string): number | null {
  const bytes = new Uint8Array(readFileSync(join(FIXTURES, name)))
  return mp4DurationMs((offset, length) => bytes.slice(offset, offset + length), bytes.length)
}

describe('v0_31_17 memo duration from a real m4a', () => {
  test('v0_31_17 a 16 kHz mono m4a reads as its ffprobe length', () => {
    expect(durationOfFile('tone-16k-mono.m4a')).toBe(2000)
  })

  test('v0_31_17 a 44.1 kHz mono m4a reads as its ffprobe length', () => {
    const ms = durationOfFile('tone-44k1-mono.m4a')
    expect(ms).not.toBeNull()
    expect(Math.abs((ms ?? 0) - 2000)).toBeLessThanOrEqual(25)
  })
})
