// v0.12 §7 risk item: "tight prompt + parse-with-repair fallback (bounded retry) —
// isolate in one function so upgrading the binding later deletes the hack." Kept in
// its own module (no native imports) specifically so it's unit-testable without
// mocking llama.rn — the same reason uuid.ts/timeline-buckets.ts live standalone.

export interface MoldResult {
  title: string
  summary: string
  tags: string[]
}

/** Defensive JSON extraction — small models occasionally wrap output in <think>/```
 * fences despite the prompt saying not to. Throws on unusable output; the caller
 * (molding.ts) surfaces that as a pipeline-stage failure (D8's retry path). */
export function parseMold(text: string): MoldResult {
  let t = text.trim()
  t = t.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  t = t.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON object found in mold output')
  }
  const raw = JSON.parse(t.slice(start, end + 1))
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 60) : ''
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 4)
    : []
  if (!title) {
    throw new Error('Mold output missing a usable title')
  }
  return { title, summary, tags }
}

/**
 * v0.31.1: did the model actually reason despite `/no_think`? Qwen3 answers the soft
 * switch with an EMPTY `<think></think>` pair, and matching the tag alone flagged
 * every drafting step "<think> LEAKED" while those runs used 39–55 tokens. Only a
 * block with something in it (or an unclosed one, cut off by the token limit) spent
 * the budget.
 */
export function leakedThinking(raw: string, reasoningContent?: string | null): boolean {
  if ((reasoningContent ?? '').trim().length > 0) return true
  const open = /<think>/i.exec(raw)
  if (!open) return false
  const rest = raw.slice(open.index + open[0].length)
  const close = /<\/think>/i.exec(rest)
  return (close ? rest.slice(0, close.index) : rest).trim().length > 0
}
