import AsyncStorage from '@react-native-async-storage/async-storage'

import { formatTimingLine, type PipelineTiming } from './pipelineTimings'
import { createTimingStore } from './timingStore'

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
 *
 * One-tap AI setup (plan step 6) learns the phone's speed from this history, so the read and
 * early writes are merged, never raced (`timingStore.ts`).
 */
const STORAGE_KEY = 'tesseract-pipeline-timings'

const store = createTimingStore({
  read: () => AsyncStorage.getItem(STORAGE_KEY),
  write: (value) => AsyncStorage.setItem(STORAGE_KEY, value),
  remove: () => AsyncStorage.removeItem(STORAGE_KEY),
})

/** `useSyncExternalStore` pair — same shape as `use-sync-activity.ts`'s. */
export function subscribeTimings(listener: () => void): () => void {
  return store.subscribe(listener)
}

/** Stable reference between writes, as useSyncExternalStore requires. */
export function getTimings(): readonly PipelineTiming[] {
  return store.get()
}

/** Load the persisted history and merge anything recorded meanwhile. Safe to call from
 *  anywhere, any number of times: every caller shares the one read and resolves once the
 *  full history is in. */
export function hydrateTimings(): Promise<void> {
  return store.hydrate()
}

/** Record one completed step: keep it, log it, persist it. Never throws. */
export function recordTiming(entry: PipelineTiming): void {
  store.record(entry)
  console.log(`[pipeline] ${entry.memoId.slice(0, 8)} ${formatTimingLine(entry)}`)
}

export function clearTimings(): void {
  store.clear()
}
