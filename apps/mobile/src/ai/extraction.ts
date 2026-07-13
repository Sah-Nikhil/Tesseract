import { addNativeLogListener, initLlama, toggleNativeLog, type LlamaContext } from 'llama.rn'
import { ensureModel, MODELS } from './modelManager'
import { EXTRACTION_SYSTEM_PROMPT } from './prompts/extractionPrompt'
import type {
  ClosenessTier,
  ContactDetails,
  ExtractionPerson,
  ExtractionResult,
  InferredField,
  ModelDownloadProgress,
} from './types'

// The LLM is kept warm across a session so batched extractions reuse the loaded
// context. The pipeline (M3) calls releaseExtractionModel() when the queue drains.
let llamaCtx: LlamaContext | null = null

// Buffer the most recent native llama.cpp log lines so a thrown error can carry
// the real cause (otherwise native failures surface only as "std::exception").
const nativeLogTail: string[] = []
let nativeLogAttached = false
function attachNativeLog(): void {
  if (nativeLogAttached) return
  nativeLogAttached = true
  toggleNativeLog(true).catch(() => {})
  addNativeLogListener((level, text) => {
    nativeLogTail.push(`[${level}] ${text}`)
    if (nativeLogTail.length > 40) nativeLogTail.shift()
  })
}

/** Re-throw a native error with the buffered llama.cpp log tail attached. */
function withNativeDetail(error: unknown): Error {
  const base = error instanceof Error ? error.message : String(error)
  const tail = nativeLogTail.slice(-15).join('\n')
  return new Error(tail ? `${base}\n--- llama native log ---\n${tail}` : base)
}

async function getContext(
  onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<LlamaContext> {
  if (llamaCtx) return llamaCtx
  attachNativeLog()
  const modelPath = await ensureModel(MODELS.qwen3, onModelProgress)
  // CPU only (n_gpu_layers: 0) — the GPU delegate is slower on this device class.
  try {
    // 2048 is ample for system prompt + a short transcript + JSON output, and
    // halves the KV cache vs 4096 (less RAM, slightly faster).
    llamaCtx = await initLlama({ model: modelPath, n_ctx: 2048, n_gpu_layers: 0 })
  } catch (e) {
    throw withNativeDetail(e)
  }
  return llamaCtx
}

/** Free the extraction model. Call when no more extractions are pending. */
export async function releaseExtractionModel(): Promise<void> {
  if (llamaCtx) {
    await llamaCtx.release()
    llamaCtx = null
  }
}

/** Stage 2 — turn a transcript into a structured, reviewable ExtractionResult. */
export async function extractFromTranscript(
  transcript: string,
  onModelProgress?: (p: ModelDownloadProgress) => void,
): Promise<ExtractionResult> {
  const ctx = await getContext(onModelProgress)
  // Build the Qwen3 ChatML prompt manually instead of using `jinja`/`messages`
  // or a `response_format` JSON grammar — both construct native objects in
  // llama.rn that threw a std::exception at completion start with this GGUF.
  // `/no_think` disables Qwen3's reasoning mode (the parser also strips <think>),
  // and the defensive parser tolerates minor JSON noise.
  const prompt =
    `<|im_start|>system\n${EXTRACTION_SYSTEM_PROMPT}\n/no_think<|im_end|>\n` +
    `<|im_start|>user\n${transcript}<|im_end|>\n` +
    `<|im_start|>assistant\n`
  try {
    const out = await ctx.completion({
      prompt,
      // Extraction JSON is small; cap generation so a non-stopping model can't
      // grind for minutes (Q8 was hitting the old 1024 cap → ~3.5 min).
      n_predict: 512,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['<|im_end|>', '<|endoftext|>'],
    } as Parameters<LlamaContext['completion']>[0])
    return parseExtraction(out.text ?? '', transcript)
  } catch (e) {
    throw withNativeDetail(e)
  }
}

// --- defensive parsing ---

function clamp01(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
}

/** Find a short transcript window around a verbatim value (for source snippets). */
function deriveSnippet(value: unknown, transcript: string): string {
  if (typeof value !== 'string' || !value) return ''
  const idx = transcript.toLowerCase().indexOf(value.toLowerCase())
  if (idx === -1) return ''
  const start = Math.max(0, idx - 24)
  const end = Math.min(transcript.length, idx + value.length + 24)
  return `${start > 0 ? '…' : ''}${transcript.slice(start, end).trim()}${end < transcript.length ? '…' : ''}`
}

/**
 * Coerce a model field into an InferredField. Tolerates BOTH the rich
 * { value, confidence, sourceSnippet } shape and a bare flat value (string /
 * array / object) — small models usually emit the latter. Confidence and source
 * snippet are filled from the overall confidence + transcript when absent.
 */
function asField<T>(
  raw: any,
  transcript: string,
  fallbackConfidence: number,
): InferredField<T> | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined

  // Rich shape: { value, confidence?, sourceSnippet? }
  if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    const value = raw.value
    if (value === null || value === undefined || value === '') return undefined
    if (Array.isArray(value) && value.length === 0) return undefined
    return {
      value: value as T,
      confidence: typeof raw.confidence === 'number' ? clamp01(raw.confidence) : fallbackConfidence,
      sourceSnippet:
        typeof raw.sourceSnippet === 'string' && raw.sourceSnippet
          ? raw.sourceSnippet
          : deriveSnippet(value, transcript),
      source: 'local',
    }
  }

  // Flat value (string / array / plain object like contactDetails).
  if (Array.isArray(raw) && raw.length === 0) return undefined
  return {
    value: raw as T,
    confidence: fallbackConfidence,
    sourceSnippet: deriveSnippet(raw, transcript),
    source: 'local',
  }
}

/** Pull the first balanced-looking JSON object out of model output. */
function extractJsonObject(text: string): unknown {
  let t = text.trim()
  // Strip <think> blocks and markdown fences if the model added them anyway.
  t = t.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  t = t.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON object found in model output')
  }
  return JSON.parse(t.slice(start, end + 1))
}

/** Coerce one raw person object into a typed ExtractionPerson (all fields optional). */
function personFromRaw(
  p: Record<string, unknown>,
  transcript: string,
  fallback: number,
): ExtractionPerson {
  return {
    name: asField<string>(p.name, transcript, fallback),
    dateOfBirth: asField<string>(p.dateOfBirth, transcript, fallback),
    bio: asField<string>(p.bio, transcript, fallback),
    whereYouKnowThemFrom: asField<string>(p.whereYouKnowThemFrom, transcript, fallback),
    quickbits: asField<string[]>(p.quickbits, transcript, fallback),
    worldview: asField<string>(p.worldview, transcript, fallback),
    basicDetails: asField<string>(p.basicDetails, transcript, fallback),
    tags: asField<string[]>(p.tags, transcript, fallback),
    closeness: asField<ClosenessTier>(p.closeness, transcript, fallback),
    contactDetails: asField<ContactDetails>(p.contactDetails, transcript, fallback),
  }
}

/** True if a person has any usable content (a name, or at least one filled field). */
function hasContent(p: ExtractionPerson): boolean {
  return Object.values(p).some((f) => f !== undefined)
}

function parseExtraction(text: string, transcript: string): ExtractionResult {
  let raw: any
  try {
    raw = extractJsonObject(text)
  } catch {
    // Truncated or invalid output → empty, zero-confidence result.
    return { people: [], overallConfidence: 0 }
  }

  const overallConfidence = clamp01(raw?.overallConfidence)
  // Per-field confidence when the model didn't provide one.
  const fallback = overallConfidence || 0.6

  let people: ExtractionPerson[] = []

  if (Array.isArray(raw?.people)) {
    // New shape: an ordered array of people, each with their own fields.
    people = raw.people
      .filter((p: unknown): p is Record<string, unknown> => !!p && typeof p === 'object')
      .map((p: Record<string, unknown>) => personFromRaw(p, transcript, fallback))
  } else if (raw?.primaryPerson || raw?.secondaryPeople || raw?.secondaryPersonMentions) {
    // Back-compat: the old { primaryPerson, secondaryPeople } shape. The primary keeps
    // its rich fields; secondaries become name-only entries.
    const primary = personFromRaw(
      (raw.primaryPerson ?? {}) as Record<string, unknown>,
      transcript,
      fallback,
    )
    const rawSecondary: any[] = Array.isArray(raw.secondaryPeople)
      ? raw.secondaryPeople
      : Array.isArray(raw.secondaryPersonMentions)
        ? raw.secondaryPersonMentions
        : []
    const secondaries = rawSecondary
      .map((m: any): ExtractionPerson | null => {
        const nameValue = typeof m === 'string' ? m : m?.name
        const name = asField<string>(nameValue, transcript, fallback)
        return name ? { name } : null
      })
      .filter((p: ExtractionPerson | null): p is ExtractionPerson => p !== null)
    people = [primary, ...secondaries]
  }

  // Drop entries with nothing usable (keeps the array clean for draft creation).
  people = people.filter(hasContent)

  return { people, overallConfidence }
}
