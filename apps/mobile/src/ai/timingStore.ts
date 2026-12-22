// The timing log's store over an injected storage, so jest can drive a slow read. `timingLog.ts`
// binds it to AsyncStorage. Pure apart from the storage it is handed.
//
// One-tap AI setup (plan step 6) reads this history to learn the phone's speed, so it must not
// lose records. The read and the first writes race: the queue can finish a memo while the
// stored history is still loading. So, as `setupStore.ts` does for the setup record:
//   - every caller of `hydrate()` shares the one read, and gets the full history when it ends;
//   - a record made before the read lands is kept in memory and buffered, nothing is written,
//     and once the read lands the buffer is merged in front of the stored history (newest
//     first, capped) and written once;
//   - a clear before the read lands wins: the stored history, once it arrives, is dropped.

import { appendTiming, MAX_TIMINGS, type PipelineTiming } from './pipelineTimings'

export interface TimingStorage {
  read(): Promise<string | null>
  write(value: string): Promise<void>
  remove(): Promise<void>
}

export interface TimingStore {
  /** Stable reference between changes, as `useSyncExternalStore` requires. */
  get(): readonly PipelineTiming[]
  subscribe(listener: () => void): () => void
  /** Resolves once the stored history is merged in (or the read failed). Shared by every caller. */
  hydrate(): Promise<void>
  record(entry: PipelineTiming): void
  clear(): void
}

function parseStored(raw: string | null): PipelineTiming[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as PipelineTiming[]).slice(0, MAX_TIMINGS) : []
  } catch {
    // A corrupt or unreadable diagnostics blob is not worth surfacing.
    return []
  }
}

export function createTimingStore(storage: TimingStorage, max: number = MAX_TIMINGS): TimingStore {
  let timings: readonly PipelineTiming[] = []
  let hydrated = false
  let hydration: Promise<void> | null = null
  /** Records made before the read landed, oldest first. */
  let early: PipelineTiming[] = []
  /** Diagnostics cleared the log before the read landed: the stored history is not wanted. */
  let clearedEarly = false
  const listeners = new Set<() => void>()

  const emit = (): void => {
    listeners.forEach((l) => {
      l()
    })
  }
  const persist = (): void => {
    void storage.write(JSON.stringify(timings)).catch(() => {})
  }

  const settle = (stored: PipelineTiming[]): void => {
    hydrated = true
    const base = clearedEarly ? [] : stored
    const merged = early.reduce<PipelineTiming[]>((list, entry) => appendTiming(list, entry, max), base.slice(0, max))
    const hadEarly = early.length > 0
    early = []
    clearedEarly = false
    timings = merged
    if (hadEarly) persist()
    emit()
  }

  return {
    get: () => timings,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    hydrate() {
      hydration ??= storage.read().then(
        (raw) => settle(parseStored(raw)),
        () => settle([]),
      )
      return hydration
    },
    record(entry) {
      timings = appendTiming(timings, entry, max)
      if (hydrated) persist()
      else early.push(entry)
      emit()
    },
    clear() {
      timings = []
      if (!hydrated) {
        early = []
        clearedEarly = true
      }
      emit()
      void storage.remove().catch(() => {})
    },
  }
}
