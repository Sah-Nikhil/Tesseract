// One-tap AI setup (2026-12-05) — the shared AI artifacts and the Windows baseline.
//
// Until now this file compared two source files as text: `slots.rs`'s AUDIO_MODELS URL
// against `modelManager.ts`'s `whisperTurbo`, because the desktop and the phone had to
// download the same weights and nothing mechanical connected them (v0.28, ADR-0044).
// Two things changed:
//
// * The model now lives in one place, `packages/shared/ai-setup/whisper-turbo.json`,
//   which both installers read (Rust at compile time, `ai::slots`; the phone in its own
//   lane). Rust's `v0_37_audio_slot_reads_the_shared_artifact` checks the desktop
//   builds its slot from it field for field.
// * The user approved a phone draft model distinct from the desktop's final weights in
//   Both mode, so "both devices use one file" is no longer the rule. What must hold is
//   that the desktop's finalizer stays this artifact.
//
// So this guards the artifact's contract and the Windows bundle's baseline instead:
// a pinned, hashed file; one audio choice; embedding slots fixed to the Vault's vector
// space; runtimes pinned to verified release archives.
//
// **This lives in `scripts/`** for the reason the old test did: it reads files with
// `node:fs`, which the mobile workspace's tsconfig cannot typecheck.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const AI_SETUP = join(ROOT, 'packages', 'shared', 'ai-setup')

interface SharedArtifact {
  id: string
  filename: string
  url: string
  bytes: number
  sha256: string
}

interface DesktopCatalog {
  version: number
  slots: { slot: string; model: string; fixed: boolean }[]
  runtimes: {
    runtime: string
    variant: string
    requires: string | null
    release: string
    filename: string
    url: string
    bytes: number
    sha256: string
  }[]
}

const readJson = <T>(name: string): T => JSON.parse(readFileSync(join(AI_SETUP, name), 'utf8')) as T

const whisper = readJson<SharedArtifact>('whisper-turbo.json')
const catalog = readJson<DesktopCatalog>('desktop-windows.json')

const SHA256 = /^[0-9a-f]{64}$/
const HF_PINNED = /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/([0-9a-f]{40})\/(.+)$/

describe('v0_37 shared whisper artifact', () => {
  test('v0_37 has exactly the agreed fields', () => {
    expect(Object.keys(whisper).sort()).toEqual(['bytes', 'filename', 'id', 'sha256', 'url'])
    expect(whisper.id).toBe('whisper-large-v3-turbo-q5_0')
  })

  test('v0_37 the URL pins a revision and serves the declared filename', () => {
    // A URL on `main` can change bytes under the same name, and every pinned hash would
    // then fail. The filename is what both apps look for on disk.
    const m = HF_PINNED.exec(whisper.url)
    expect(m).not.toBeNull()
    expect(m![2]).toBe(whisper.filename)
    expect(whisper.filename.endsWith('.bin')).toBe(true)
  })

  test('v0_37 the size and hash are exact, not approximate', () => {
    expect(whisper.sha256).toMatch(SHA256)
    expect(Number.isInteger(whisper.bytes)).toBe(true)
    // Verified by a full download on 2026-12-05: 574,041,195 bytes.
    expect(whisper.bytes).toBe(574_041_195)
  })
})

describe('v0_37 Windows desktop bundle', () => {
  test('v0_37 every slot appears once and audio is the shared finalizer', () => {
    const slots = catalog.slots.map((s) => s.slot)
    expect([...slots].sort()).toEqual(['audio', 'captioning', 'generative', 'image', 'text'])
    const audio = catalog.slots.filter((s) => s.slot === 'audio')
    expect(audio).toHaveLength(1) // no new audio choices on Windows
    expect(audio[0]!.model).toBe(whisper.id)
  })

  test('v0_37 only the embedding slots are fixed to the Vault vector space', () => {
    for (const s of catalog.slots) expect(s.fixed).toBe(s.slot === 'text' || s.slot === 'image')
    expect(catalog.slots.find((s) => s.slot === 'text')!.model).toBe('embeddinggemma-300m-q8')
    expect(catalog.slots.find((s) => s.slot === 'image')!.model).toBe('siglip2-base-patch16-256-vision-fp16')
  })

  test('v0_37 runtimes are pinned x64 release archives with exact hashes', () => {
    const names = new Set(catalog.runtimes.map((r) => r.runtime))
    expect(names).toEqual(new Set(['llama-server', 'whisper-server']))
    for (const r of catalog.runtimes) {
      expect(r.url).toBe(
        `https://github.com/ggml-org/${r.runtime === 'llama-server' ? 'llama.cpp' : 'whisper.cpp'}/releases/download/${r.release}/${r.filename}`,
      )
      expect(r.filename).toMatch(/-x64\.zip$/)
      expect(r.sha256).toMatch(SHA256)
      expect(Number.isInteger(r.bytes) && r.bytes > 1_000_000).toBe(true)
    }
    // Every runtime has a build any machine can run (the last fallback needs nothing).
    for (const name of names) {
      const list = catalog.runtimes.filter((r) => r.runtime === name)
      expect(list[list.length - 1]!.requires).toBeNull()
    }
  })

  test('v0_37 the Rust core reads these files rather than a copy', () => {
    // Ownership, not value parity: the values are checked by Rust's own tests against
    // the parsed JSON. This only fails if someone inlines a second copy.
    const slotsRs = readFileSync(join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'ai', 'slots.rs'), 'utf8')
    const catalogRs = readFileSync(join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'ai', 'catalog.rs'), 'utf8')
    expect(slotsRs).toContain('packages/shared/ai-setup/whisper-turbo.json")')
    expect(catalogRs).toContain('packages/shared/ai-setup/desktop-windows.json")')
    expect(slotsRs).not.toContain(whisper.sha256)
  })
})
