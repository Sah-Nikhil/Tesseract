import {
  addScriptCheck,
  createScriptCheckStore,
  EMPTY_SCRIPT_CHECKS,
  formatScriptCheckLine,
  formatScriptCounts,
  MAX_RECENT,
  parseScriptChecks,
  type ScriptCheckEntry,
} from './scriptChecks'

// v0.37.2 (the user's decision of 2026-12-21): the wrong-script count behind Diagnostics.

const entry = (memoId: string, at: number, outcome: ScriptCheckEntry['outcome'] = 'redecoded'): ScriptCheckEntry => ({
  memoId,
  at,
  outcome,
  firstScript: 'Arab',
  language: 'hi',
  languages: ['en', 'hi'],
})

describe('v0_37_2 the wrong-script count', () => {
  it('v0_37_2 counts each memo once by outcome, newest first, from the first date', () => {
    let s = addScriptCheck(EMPTY_SCRIPT_CHECKS, entry('a', 10))
    s = addScriptCheck(s, entry('b', 20, 'failed'))
    s = addScriptCheck(s, entry('c', 30))
    expect(s.counts).toEqual({ redecoded: 2, converted: 0, failed: 1 })
    expect(s.since).toBe(10)
    expect(s.recent.map((e) => e.memoId)).toEqual(['c', 'b', 'a'])
  })

  it('v0_37_2 a retried memo keeps only its latest outcome, and an older attempt never replaces it', () => {
    let s = addScriptCheck(EMPTY_SCRIPT_CHECKS, entry('a', 10, 'failed'))
    s = addScriptCheck(s, entry('a', 20, 'failed'))
    s = addScriptCheck(s, entry('a', 30, 'redecoded'))
    expect(s.counts).toEqual({ redecoded: 1, converted: 0, failed: 0 })
    s = addScriptCheck(s, entry('a', 25, 'failed'))
    expect(s.counts).toEqual({ redecoded: 1, converted: 0, failed: 0 })
    expect(s.recent).toHaveLength(1)
  })

  it('v0_37_2 caps the recent list but never the counts', () => {
    let s = EMPTY_SCRIPT_CHECKS
    for (let i = 0; i < MAX_RECENT + 5; i++) s = addScriptCheck(s, entry(`m${i}`, i))
    expect(s.recent).toHaveLength(MAX_RECENT)
    expect(s.counts.redecoded).toBe(MAX_RECENT + 5)
  })

  it('v0_37_2 formats the headline and a line', () => {
    expect(formatScriptCounts({ redecoded: 3, converted: 0, failed: 1 })).toBe('3 decoded again · 0 converted · 1 failed')
    expect(formatScriptCheckLine(entry('0193ab12-ffff', 1, 'failed'))).toBe('0193ab12 failed    Arab→hi  en,hi')
  })

  it('v0_37_2 a stored blob keeps only well-formed entries', () => {
    const good = entry('ok', 5, 'failed')
    const raw = JSON.stringify({ since: 1, byMemo: { ok: good, bad: null, worse: { memoId: 7 }, odd: { ...good, memoId: 'odd', outcome: 'x' } } })
    const s = parseScriptChecks(raw)
    expect(Object.keys(s.byMemo)).toEqual(['ok'])
    expect(s.counts.failed).toBe(1)
    expect(parseScriptChecks('{"since":1,"byMemo":[null]}')).toEqual(EMPTY_SCRIPT_CHECKS)
    expect(parseScriptChecks('{not json')).toEqual(EMPTY_SCRIPT_CHECKS)
  })
})

describe('v0_37_2 the wrong-script store', () => {
  /** A storage whose reads are answered by hand, in order. */
  const storage = () => {
    const reads: { resolve: (v: string | null) => void; reject: (e: Error) => void }[] = []
    const writes: string[] = []
    return {
      reads,
      writes,
      storage: {
        read: () => new Promise<string | null>((resolve, reject) => reads.push({ resolve, reject })),
        write: (v: string) => (writes.push(v), Promise.resolve()),
      },
    }
  }
  const stored = JSON.stringify({ since: 5, byMemo: { old: entry('old', 5, 'failed') } })

  it('v0_37_2 a check counted before the stored state loads is added to it, not written over it', async () => {
    const s = storage()
    const store = createScriptCheckStore(s.storage)
    const loading = store.hydrate()
    store.record(entry('new', 50))
    expect(s.writes).toEqual([])
    s.reads[0].resolve(stored)
    await loading
    expect(store.get().counts).toEqual({ redecoded: 1, converted: 0, failed: 1 })
    expect(store.get().recent.map((e) => e.memoId)).toEqual(['new', 'old'])
    expect(Object.keys(JSON.parse(s.writes[0]).byMemo).sort()).toEqual(['new', 'old'])
  })

  it('v0_37_2 a failed read writes nothing, and the next read still merges the stored history', async () => {
    const s = storage()
    const store = createScriptCheckStore(s.storage)
    const first = store.hydrate()
    store.record(entry('new', 50))
    s.reads[0].reject(new Error('storage busy'))
    await first
    store.record(entry('newer', 60))
    expect(s.writes).toEqual([])
    const second = store.hydrate()
    s.reads[1].resolve(stored)
    await second
    expect(store.get().counts).toEqual({ redecoded: 2, converted: 0, failed: 1 })
    expect(Object.keys(JSON.parse(s.writes[0]).byMemo).sort()).toEqual(['new', 'newer', 'old'])
  })
})
