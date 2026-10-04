// v0.31.1 — the card-placement spiral is written twice, and its numbers must agree.
//
// `commands/canvas.rs`'s `free_spot_avoiding` and `apps/desktop/src/lib/spawn.ts`'s
// `freeSpot` are the same algorithm in two languages (KNOWN_ISSUES § v0.20.4, "The spiral
// is still written twice"), kept in step by comments only. A constant changed on one side
// alone makes the desktop and the Rust placement disagree about where a card fits, with
// no error anywhere. Same treatment as `whisper-model-parity.test.ts`: read both files
// off disk and compare.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const rust = readFileSync(join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'commands', 'canvas.rs'), 'utf8')
const ts = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'lib', 'spawn.ts'), 'utf8')

function rustConst(name: string): number {
  const m = rust.match(new RegExp(`const ${name}: (?:f64|i64) = ([0-9.]+);`))
  if (!m) throw new Error(`${name} not found in canvas.rs`)
  return Number(m[1])
}

function tsConst(pattern: RegExp, what: string): number {
  const m = ts.match(pattern)
  if (!m) throw new Error(`${what} not found in spawn.ts`)
  return Number(m[1])
}

describe('v0_31_1 spawn spiral parity', () => {
  test('v0_31_1 card size, gap and ring count are the same in Rust and TypeScript', () => {
    expect(tsConst(/export const CARD_W = (\d+);/, 'CARD_W')).toBe(rustConst('SPAWN_CARD_W'))
    expect(tsConst(/export const CARD_H = (\d+);/, 'CARD_H')).toBe(rustConst('SPAWN_CARD_H'))
    expect(tsConst(/const GAP = (\d+);/, 'GAP')).toBe(rustConst('SPAWN_GAP'))
    // `freeSpot`'s default, the one call sites rely on.
    expect(tsConst(/maxRing = (\d+),/, 'freeSpot maxRing default')).toBe(rustConst('SPAWN_MAX_RING'))
  })
})
