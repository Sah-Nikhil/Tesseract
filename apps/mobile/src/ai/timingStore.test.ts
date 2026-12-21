import { desktopTranscriptTiming, type PipelineTiming } from './pipelineTimings'
import { createTimingStore, type TimingStorage } from './timingStore'

/** Storage whose read resolves only when the test says so. */
function deferredStorage(stored: PipelineTiming[] | null) {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const writes: string[] = []
  let removed = 0
  const storage: TimingStorage = {
    read: () => gate.then(() => (stored ? JSON.stringify(stored) : null)),
    write: (value) => {
      writes.push(value)
      return Promise.resolve()
    },
    remove: () => {
      removed += 1
      return Promise.resolve()
    },
  }
  return { storage, release, writes, removedCount: () => removed }
}

const t = (id: string, at: number): PipelineTiming => desktopTranscriptTiming(id, 0, at)
const ids = (xs: readonly PipelineTiming[]): string[] => xs.map((x) => x.memoId)

describe('v0_37 timing history hydration', () => {
  it('a record made while the read is pending is merged in front of the stored history, written once', async () => {
    const s = deferredStorage([t('old2', 2), t('old1', 1)])
    const store = createTimingStore(s.storage)
    const first = store.hydrate()
    store.record(t('new', 3))
    // A second reader (setup's Apply, the offer refresh) shares the same read.
    const second = store.hydrate()
    expect(second).toBe(first)
    expect(s.writes).toEqual([]) // nothing written over the stored history yet
    s.release()
    await second
    expect(ids(store.get())).toEqual(['new', 'old2', 'old1'])
    expect(s.writes).toHaveLength(1)
    expect(ids(JSON.parse(s.writes[0] ?? '[]') as PipelineTiming[])).toEqual(['new', 'old2', 'old1'])
    // After the read, a record writes straight away.
    store.record(t('later', 4))
    expect(ids(JSON.parse(s.writes[1] ?? '[]') as PipelineTiming[])).toEqual(['later', 'new', 'old2', 'old1'])
  })

  it('keeps the merged history capped', async () => {
    const s = deferredStorage([t('a', 1), t('b', 0)])
    const store = createTimingStore(s.storage, 2)
    void store.hydrate()
    store.record(t('c', 2))
    s.release()
    await store.hydrate()
    expect(ids(store.get())).toEqual(['c', 'a'])
  })

  it('a clear while the read is pending drops the stored history, keeping only later records', async () => {
    const s = deferredStorage([t('old', 1)])
    const store = createTimingStore(s.storage)
    void store.hydrate()
    store.record(t('before-clear', 2))
    store.clear()
    store.record(t('after-clear', 3))
    s.release()
    await store.hydrate()
    expect(ids(store.get())).toEqual(['after-clear'])
    expect(s.removedCount()).toBe(1)
  })

  it('a clear with nothing recorded afterwards writes nothing back', async () => {
    const s = deferredStorage([t('old', 1)])
    const store = createTimingStore(s.storage)
    void store.hydrate()
    store.clear()
    s.release()
    await store.hydrate()
    expect(store.get()).toEqual([])
    expect(s.writes).toEqual([])
  })
})
