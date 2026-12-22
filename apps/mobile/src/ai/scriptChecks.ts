// v0.37.2 (the user's decision of 2026-12-21): a count of memos whose first decode came out in a
// script none of their languages use (Hindi heard as Urdu, in Arabic script), and how each ended:
// rescued by the second decode, rewritten by the script converter (not built yet), or failed
// ("Couldn't transcribe this memo in Hindi."). The numbers decide whether the converter is worth
// building, so they are kept across launches and shown in Diagnostics. `scriptCheckLog.ts` binds
// the store to AsyncStorage; everything here is pure apart from the storage it is handed.
//
// One outcome per memo, the latest: a retry or "Transcribe again" of the same memo replaces its
// earlier outcome rather than counting twice, so a memo retried four times weighs what any other
// memo weighs (review of 2026-12-21).
//
// Same hydration rules as `timingStore.ts`: a check counted before the stored state has loaded is
// buffered and merged in once it lands, never written over it. A failed read writes nothing and
// keeps the buffer, so a passing storage error never replaces the stored history.

import type { ScriptCheck, ScriptCheckOutcome } from '@tesseract/shared'

/** One wrong-script memo on this phone. */
export interface ScriptCheckEntry extends ScriptCheck {
  memoId: string
  at: number
  /** The languages the memo was captured in. */
  languages: string[]
}

export interface ScriptCheckState {
  /** When the first check was counted; null before any. */
  since: number | null
  /** Each memo's latest outcome. */
  byMemo: Record<string, ScriptCheckEntry>
  /** Derived from `byMemo`: memos per outcome. */
  counts: Record<ScriptCheckOutcome, number>
  /** Derived from `byMemo`: newest first, capped at `MAX_RECENT`. */
  recent: ScriptCheckEntry[]
}

export const MAX_RECENT = 20
const OUTCOMES: readonly ScriptCheckOutcome[] = ['redecoded', 'converted', 'failed']

export const EMPTY_SCRIPT_CHECKS: ScriptCheckState = {
  since: null,
  byMemo: {},
  counts: { redecoded: 0, converted: 0, failed: 0 },
  recent: [],
}

function derive(since: number | null, byMemo: Record<string, ScriptCheckEntry>): ScriptCheckState {
  const counts: Record<ScriptCheckOutcome, number> = { redecoded: 0, converted: 0, failed: 0 }
  const all = Object.values(byMemo)
  for (const e of all) counts[e.outcome] += 1
  const recent = all.sort((a, b) => b.at - a.at).slice(0, MAX_RECENT)
  return { since, byMemo, counts, recent }
}

export function addScriptCheck(state: ScriptCheckState, entry: ScriptCheckEntry): ScriptCheckState {
  const earlier = state.byMemo[entry.memoId]
  // A late write of an older attempt never replaces a newer one.
  if (earlier && earlier.at > entry.at) return state
  return derive(state.since === null ? entry.at : Math.min(state.since, entry.at), { ...state.byMemo, [entry.memoId]: entry })
}

/** The headline: "3 decoded again · 0 converted · 1 failed". */
export function formatScriptCounts(counts: Record<ScriptCheckOutcome, number>): string {
  return `${counts.redecoded} decoded again · ${counts.converted} converted · ${counts.failed} failed`
}

/** One entry as a Diagnostics / logcat line: "0193ab12 failed    Arab→hi  en,hi". */
export function formatScriptCheckLine(e: ScriptCheckEntry): string {
  return `${e.memoId.slice(0, 8)} ${e.outcome.padEnd(9)} ${e.firstScript ?? '?'}→${e.language}  ${e.languages.join(',')}`
}

function isEntry(v: unknown): v is ScriptCheckEntry {
  if (typeof v !== 'object' || v === null) return false
  const e = v as Record<string, unknown>
  return (
    typeof e.memoId === 'string' &&
    typeof e.at === 'number' &&
    OUTCOMES.includes(e.outcome as ScriptCheckOutcome) &&
    (e.firstScript === null || typeof e.firstScript === 'string') &&
    typeof e.language === 'string' &&
    Array.isArray(e.languages) &&
    e.languages.every((l) => typeof l === 'string')
  )
}

/** The stored blob, keeping only well-formed entries (a bad one would break the screen). */
export function parseScriptChecks(raw: string | null): ScriptCheckState {
  if (!raw) return EMPTY_SCRIPT_CHECKS
  try {
    const v = JSON.parse(raw) as { since?: unknown; byMemo?: unknown }
    const byMemo: Record<string, ScriptCheckEntry> = {}
    if (typeof v?.byMemo === 'object' && v.byMemo !== null) {
      for (const e of Object.values(v.byMemo as Record<string, unknown>)) if (isEntry(e)) byMemo[e.memoId] = e
    }
    const since = typeof v?.since === 'number' ? v.since : null
    return derive(Object.keys(byMemo).length > 0 ? since : null, byMemo)
  } catch {
    // A corrupt diagnostics blob is not worth surfacing.
    return EMPTY_SCRIPT_CHECKS
  }
}

export interface ScriptCheckStorage {
  read(): Promise<string | null>
  write(value: string): Promise<void>
}

export interface ScriptCheckStore {
  /** Stable reference between changes, as `useSyncExternalStore` requires. */
  get(): ScriptCheckState
  subscribe(listener: () => void): () => void
  /** Resolves once the stored state is merged in, or the read failed (a later call reads again). */
  hydrate(): Promise<void>
  record(entry: ScriptCheckEntry): void
}

export function createScriptCheckStore(storage: ScriptCheckStorage): ScriptCheckStore {
  let state: ScriptCheckState = EMPTY_SCRIPT_CHECKS
  let hydrated = false
  let hydration: Promise<void> | null = null
  /** Checks counted before a read succeeded, oldest first. */
  let early: ScriptCheckEntry[] = []
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((l) => l())
  const persist = () => {
    void storage.write(JSON.stringify({ since: state.since, byMemo: state.byMemo })).catch(() => {})
  }
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    hydrate() {
      if (hydrated) return Promise.resolve()
      hydration ??= storage.read().then(
        (raw) => {
          hydrated = true
          const hadEarly = early.length > 0
          state = early.reduce((s, e) => addScriptCheck(s, e), parseScriptChecks(raw))
          early = []
          if (hadEarly) persist()
          emit()
        },
        () => {
          // Nothing is known about what is stored: write nothing, keep the buffer, read again next time.
          hydration = null
        },
      )
      return hydration
    },
    record(entry) {
      state = addScriptCheck(state, entry)
      if (hydrated) persist()
      else early.push(entry)
      emit()
    },
  }
}
