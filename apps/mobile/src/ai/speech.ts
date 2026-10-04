/**
 * Does a transcript contain any speech? (v0.31.1)
 *
 * Whisper describes non-speech instead of returning nothing: "*phone rings*",
 * "[BLANK_AUDIO]", "(music)", "♪". A tone-only memo came back as "*phone rings*" and
 * was saved as its transcript, done for good. Speech here means a letter or digit
 * outside `*…*`, `[…]` and `(…)`. A real transcript keeps its annotations; this only
 * decides whether there is anything else.
 *
 * Mirrors `is_speech` in `apps/desktop/src-tauri/src/ai/transcribe.rs`, so a memo
 * reads the same whichever device transcribes it — change both.
 */
export function isSpeech(transcript: string): boolean {
  let square = 0
  let round = 0
  let star = false
  for (const c of transcript) {
    if (c === '[') square += 1
    else if (c === ']') square = Math.max(0, square - 1)
    else if (c === '(') round += 1
    else if (c === ')') round = Math.max(0, round - 1)
    else if (c === '*') star = !star
    else if (square === 0 && round === 0 && !star && /[\p{L}\p{N}]/u.test(c)) return true
  }
  return false
}
