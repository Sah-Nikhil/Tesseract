// v0.28 (ADR-0044) — the desktop and the phone must transcribe with the same weights.
//
// `ai/slots.rs`'s AUDIO_MODELS and `apps/mobile/src/ai/modelManager.ts`'s
// `whisperTurbo` name the same model file at the same URL, in two languages, and
// nothing mechanical connects them. That is the shape this repo has been bitten by
// before (`MARK_DP`/`0.4507`, and v0.26's manifest-vs-Kotlin pair), so it gets the
// same treatment: a test that reads both files off disk and compares them.
//
// Why it matters that they agree: the two devices split one job by capability
// (ADR-0043), so a memo can be transcribed by either. If the model files diverge,
// the same recording reads differently depending on which machine reached it first
// — and there is no surface anywhere that would show why.
//
// **This lives in `scripts/` and not `apps/desktop/`** for the same reason v0.26's
// manifest test does: it reads files with `node:fs`, and the mobile workspace's
// tsconfig is `"types": ["jest"]` with no node types resolvable, so the import is a
// typecheck error there whose only fix is an install a worktree must not do.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const SLOTS_RS = join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'ai', 'slots.rs')
const MODEL_MANAGER_TS = join(ROOT, 'apps', 'mobile', 'src', 'ai', 'modelManager.ts')

const slots = readFileSync(SLOTS_RS, 'utf8')
const modelManager = readFileSync(MODEL_MANAGER_TS, 'utf8')

/** The `AUDIO_MODELS` const body — scoped so a URL elsewhere in the file can't pass. */
function audioModelsBlock(source: string): string {
  const start = source.indexOf('pub const AUDIO_MODELS')
  expect(start).toBeGreaterThan(-1)
  const end = source.indexOf('pub fn models_for', start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

/** The `whisperTurbo` descriptor body on the mobile side. */
function whisperTurboBlock(source: string): string {
  const start = source.indexOf('whisperTurbo:')
  expect(start).toBeGreaterThan(-1)
  // The descriptor ends at the next top-level key in MODELS.
  const end = source.indexOf('qwen3:', start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

function soleUrl(block: string): string {
  const urls = block.match(/https:\/\/[^\s"']+/g) ?? []
  // Exactly one live URL per block — a commented-out alternative (modelManager
  // carries one for a Qwen variant) would otherwise make this assertion ambiguous.
  expect(urls.length).toBe(1)
  return urls[0]!
}

describe('v0_28 whisper model parity between the desktop slot and the phone', () => {
  test('v0_28 both devices download the same weights from the same URL', () => {
    const desktopUrl = soleUrl(audioModelsBlock(slots))
    const mobileUrl = soleUrl(whisperTurboBlock(modelManager))
    expect(desktopUrl).toBe(mobileUrl)
  })

  test('v0_28 the desktop declares the filename that URL actually serves', () => {
    const block = audioModelsBlock(slots)
    const url = soleUrl(block)
    const served = url.split('/').pop()!
    // `audio_model_path` finds the first `.bin` in the slot dir, so a declared
    // filename that disagrees with the served one means the download lands under a
    // name nothing looks for — and the slot reports "model not downloaded" forever
    // with the file sitting right there.
    expect(block).toContain(`filename: "${served}"`)
    expect(served.endsWith('.bin')).toBe(true)
  })

  test('v0_28 the declared size is in the right order of magnitude', () => {
    const block = audioModelsBlock(slots)
    const sizeMb = Number(/size_mb:\s*(\d+)/.exec(block)?.[1])
    // Feeds the disk-space preflight and the Settings label. A wrong figure here
    // approves a download that then fails part-way with no disk left.
    expect(sizeMb).toBeGreaterThan(400)
    expect(sizeMb).toBeLessThan(800)
  })
})
