// v0.45.1: fits a transcript into the drafting model's context. Pure, with the tokenizer passed
// in, so jest can test it (`molding.ts` has the native side).
//
// llama.rn does not shorten a prompt that is too long: it fails the call with "Context is full"
// (`rn-completion.cpp` `loadPrompt`, `RNLlamaJSI.cpp` `llamaCompletion`). A prompt that fits but
// leaves no room for the reply is quieter and just as bad: the reply is cut mid-JSON with no
// error, and `parseMold` rejects it. A limit in characters cannot prevent either, because
// Devanagari costs several times more tokens per character than English. So the prompt is
// measured with the model's own tokenizer.

import { MOLD_SYSTEM_PROMPT } from './prompts/moldPrompt'

/** Not raised for long memos: the cache for 4,096 tokens takes about 224 MiB more on a phone
 *  that already drafts at 0.1 tokens/s when memory runs short, and twice the prompt takes twice
 *  as long to read, all for a title. */
export const MOLD_CONTEXT_TOKENS = 2048
/** The reply's cap (`n_predict`). */
export const MOLD_REPLY_TOKENS = 256
/** Spare room, for a start token `completion` could add that `tokenize` does not count. */
const MARGIN_TOKENS = 8
/** The longest prompt that still leaves the whole reply its room. */
export const MOLD_PROMPT_TOKENS = MOLD_CONTEXT_TOKENS - MOLD_REPLY_TOKENS - MARGIN_TOKENS

/** Stands where the middle of a long transcript was left out. */
export const MOLD_GAP = '\n[...]\n'

/** How much of the kept text comes from the start. A memo names its subject early, so the title
 *  needs the start; its conclusion comes last, so the summary needs the end. */
const START_SHARE = 0.75
/** How far a cut moves to land on a space instead of inside a word. */
const WORD_REACH = 40
/** Each try measures the prompt once. Two or three are normally enough. */
const MAX_TRIES = 8

/** How many tokens the model makes of `text`. */
export type CountTokens = (text: string) => Promise<number>

export function buildMoldPrompt(transcript: string): string {
  return (
    `<|im_start|>system\n${MOLD_SYSTEM_PROMPT}\n/no_think<|im_end|>\n` +
    `<|im_start|>user\n${transcript}<|im_end|>\n` +
    `<|im_start|>assistant\n`
  )
}

const MARK = /^\p{M}/u
/** Signs that join the next letter to the one before (क् + ष = क्ष): the viramas of the Indic
 *  scripts from Devanagari to Malayalam, and the zero-width joiner. */
const JOINS_NEXT = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u200D]/

/** Whether cutting before `at` leaves every visible character whole. */
function isCleanCut(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return true
  const next = text.charCodeAt(at)
  const before = text.charCodeAt(at - 1)
  // Between the two halves of a surrogate pair.
  if (next >= 0xdc00 && next <= 0xdfff && before >= 0xd800 && before <= 0xdbff) return false
  // Before a vowel sign or other mark, or a zero-width joiner or non-joiner.
  if (next === 0x200c || next === 0x200d || MARK.test(text.slice(at, at + 2))) return false
  return !JOINS_NEXT.test(text.charAt(at - 1))
}

/** The cut nearest `at` in direction `step` (-1 or 1): at a space if one is close, otherwise
 *  between two whole characters. */
function cutNear(text: string, at: number, step: -1 | 1): number {
  for (let i = at, n = 0; n <= WORD_REACH && i > 0 && i < text.length; i += step, n++) {
    if (/\s/.test(text.charAt(step < 0 ? i : i - 1))) return i
  }
  let i = at
  while (i > 0 && i < text.length && !isCleanCut(text, i)) i += step
  return i
}

/** The start and end of `text`, about `keep` characters in all and never more. */
export function keepStartAndEnd(text: string, keep: number): string {
  if (keep >= text.length) return text
  if (keep <= 0) return ''
  const startLength = Math.ceil(keep * START_SHARE)
  const start = text.slice(0, cutNear(text, startLength, -1)).trimEnd()
  const end = text.slice(cutNear(text, text.length - (keep - startLength), 1)).trimStart()
  return start + MOLD_GAP + end
}

function utf8Bytes(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

/**
 * Without a tokenizer: short enough to fit whatever the language. The model's tokenizer works on
 * UTF-8 bytes, so a text never has more tokens than bytes. Applied to the transcript only, since
 * counting the English instructions that way would leave it almost nothing; those are taken at 3
 * characters a token (measured: over 4).
 */
function fitByBytes(transcript: string): string {
  const room = MOLD_PROMPT_TOKENS - Math.ceil(buildMoldPrompt('').length / 3)
  let keep = transcript.length
  let kept = transcript
  while (keep > 0 && utf8Bytes(kept) > room) {
    keep = Math.min(keep - 1, Math.floor((keep * room) / utf8Bytes(kept)))
    kept = keepStartAndEnd(transcript, keep)
  }
  return kept
}

/**
 * The drafting prompt for `transcript`, no longer than `MOLD_PROMPT_TOKENS`. A memo that fits
 * goes in whole; a longer one keeps its start and end. Never throws because of the tokenizer: if
 * it fails, a shorter text that fits in any language is used instead.
 */
export async function fitMoldPrompt(transcript: string, countTokens: CountTokens): Promise<string> {
  const count = async (prompt: string): Promise<number> => {
    const tokens = await countTokens(prompt)
    if (!(tokens > 0)) throw new Error('the tokenizer returned no count')
    return tokens
  }
  try {
    let prompt = buildMoldPrompt(transcript)
    let tokens = await count(prompt)
    if (tokens <= MOLD_PROMPT_TOKENS) return prompt

    const instructions = await count(buildMoldPrompt(''))
    const room = MOLD_PROMPT_TOKENS - instructions
    let keep = transcript.length
    for (let i = 0; i < MAX_TRIES && room > 0; i++) {
      // Scale by how far over the last try was, and a little more so the next one lands inside.
      keep = Math.floor(((keep * room) / (tokens - instructions)) * 0.98)
      prompt = buildMoldPrompt(keepStartAndEnd(transcript, keep))
      tokens = await count(prompt)
      if (tokens <= MOLD_PROMPT_TOKENS) return prompt
    }
  } catch {
    // Fall through to the length that needs no tokenizer.
  }
  return buildMoldPrompt(fitByBytes(transcript))
}
