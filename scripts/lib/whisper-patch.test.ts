// v0.31.2 — the phone's short Whisper window exists only through a dependency patch.
//
// `apps/mobile/src/ai/transcription.ts` passes `audioCtx`, which whisper.rn reads for Whisper
// only because `patches/whisper.rn@0.7.4.patch` adds it. bun applies a patch only to the exact
// version it is registered for, and only from the ROOT package.json (KNOWN_ISSUES: the
// audio-studio patch sat in apps/mobile and applied to nothing). A version bump without a new
// patch would leave the option silently ignored and every memo back on the full 30 s window.

import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const mobilePkg = JSON.parse(readFileSync(join(ROOT, 'apps', 'mobile', 'package.json'), 'utf8'))

describe('v0_31_2 whisper.rn patch', () => {
  test('v0_31_2 the patch is registered for exactly the whisper.rn version the phone uses', () => {
    const version: string = mobilePkg.dependencies['whisper.rn']
    expect(version).toMatch(/^\d+\.\d+\.\d+$/) // pinned: a range could resolve past the patch
    const patchPath: string | undefined = rootPkg.patchedDependencies?.[`whisper.rn@${version}`]
    expect(patchPath).toBeDefined()
    expect(mobilePkg.patchedDependencies).toBeUndefined() // bun ignores it there
    expect(existsSync(join(ROOT, patchPath as string))).toBe(true)
  })

  test('v0_31_2 the patch makes Whisper read audioCtx', () => {
    const version: string = mobilePkg.dependencies['whisper.rn']
    const patch = readFileSync(join(ROOT, rootPkg.patchedDependencies[`whisper.rn@${version}`]), 'utf8')
    expect(patch).toContain('+++ b/cpp/jsi/RNWhisperJSI.cpp')
    expect(patch).toContain('+        getIntProperty(runtime, options, "audioCtx", config.params.audio_ctx);')
    expect(patch).toContain('+  audioCtx?: number')
    expect(patch).not.toContain('\r')
  })

  // Lab only (one-tap AI setup): fine-tunes trained with <|notimestamps|> (IndicWhisper,
  // Zindagi) decode garbage in timestamp mode, and whisper.rn 0.7.4 never sets
  // `no_timestamps` itself (whisper.cpp's default is false). Without this hunk the lab's
  // `noTimestamps` rows and the `whisper.rn/whisper-vadchunk` engine would silently measure
  // timestamp decoding.
  test('v0_37 the patch makes Whisper read noTimestamps into params.no_timestamps', () => {
    const version: string = mobilePkg.dependencies['whisper.rn']
    const patch = readFileSync(join(ROOT, rootPkg.patchedDependencies[`whisper.rn@${version}`]), 'utf8')
    expect(patch).toContain('+    config.params.no_timestamps =')
    expect(patch).toContain(
      '+        getBoolProperty(runtime, options, "noTimestamps", config.params.no_timestamps);',
    )
    expect(patch).toContain('+  noTimestamps?: boolean')
    expect(patch).toContain('+    noTimestamps?: boolean;')
  })
})
