import AsyncStorage from '@react-native-async-storage/async-storage'

import {
  appendTiming,
  formatTimingLine,
  MAX_TIMINGS,
  type PipelineTiming,
} from './pipelineTimings'

/**
 * v0.21.2 — the store behind `pipelineTimings.ts`'s pure helpers.
 *
 * Kept separate from them because AsyncStorage is a native module and the ring
 * buffer / formatting must stay unit-testable (apps/mobile's pure-seam-only policy).
 *
 * Persisted rather than in-memory because the whole point is to read the numbers
 * *after* a slow run, and a pipeline that takes minutes is exactly the one Android
 * is most likely to kill before you get to look. Writes are fire-and-forget: losing
 * a diagnostics record is never worth failing a pipeline step over.
 */
const STORAGE_KEY = 'tesseract-pipeline-timings'

let timings: readonly PipelineTiming[] = []
let hydrated = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

/** `useSyncExternalStore` pair — same shape as `use-sync-activity.ts`'s. */
export function subscribeTimings(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Stable reference between writes, as useSyncExternalStore requires. */
export function getTimings(): readonly PipelineTiming[] {
  return timings
}

/**
 * Load persisted records. Call once from a screen that displays them.
 *
 * Deliberately a no-op once anything has been recorded this session: a hydrate that
 * resolved after a live `recordTiming` would otherwise overwrite the fresh record
 * with the stale list. Losing history on a launch that immediately transcribed is
 * the harmless side of that trade.
 */
export async function hydrateTimings(): Promise<void> {
  if (hydrated || timings.length > 0) return
  hydrated = true
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    if (timings.length > 0) return
    timings = (parsed as PipelineTiming[]).slice(0, MAX_TIMINGS)
    emit()
  } catch {
    // A corrupt or unreadable diagnostics blob is not worth surfacing.
  }
}

/** Record one completed step: keep it, log it, persist it. Never throws. */
export function recordTiming(entry: PipelineTiming): void {
  timings = appendTiming(timings, entry)
  emit()
  console.log(`[pipeline] ${entry.memoId.slice(0, 8)} ${formatTimingLine(entry)}`)
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(timings)).catch(() => {})
}

export function clearTimings(): void {
  timings = []
  emit()
  void AsyncStorage.removeItem(STORAGE_KEY).catch(() => {})
}
