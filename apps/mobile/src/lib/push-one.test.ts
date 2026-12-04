import type { TesseractObject } from '@tesseract/shared';

import { createNoteDrafts } from './note-drafts';
import { createNoteWriteGate, storePulledRow } from './note-session';
import { pushOneNote, refusedBy, type PushOneResult } from './push-one';
import { takeDesktopMessage, takeDesktopRow, takeEndsConflict, type TakeDesktopResult } from './take-desktop-row';

const DESKTOP = {
  id: 'n1',
  type: 'note',
  title: 'T',
  content: 'desktop edit',
  createdAt: 1,
  modifiedAt: 900,
} as unknown as TesseractObject;

/** A newer desktop edit made while the user looked at the conflict (review finding 2). */
const NEWER = { ...DESKTOP, content: 'newer desktop edit', modifiedAt: 1200 } as TesseractObject;

const PHONE_ROW = { id: 'n1', modifiedAt: 100, title: 'Phone title', content: 'phone edit' };

class Conflict extends Error {
  constructor(public current: TesseractObject) {
    super('409');
  }
}

function pushDeps(
  send: () => Promise<unknown>,
  pending: { id: string; modifiedAt: number; title?: string | null; content?: string | null } | null = {
    id: 'n1',
    modifiedAt: 100,
  },
) {
  const log: string[] = [];
  return {
    log,
    deps: {
      loadPending: () => Promise.resolve(pending),
      send: () => {
        log.push('send');
        return send();
      },
      clear: (row: { modifiedAt: number }) => {
        log.push(`clear@${row.modifiedAt}`);
        return Promise.resolve();
      },
      conflictOf: (e: unknown) => (e instanceof Conflict ? e.current : null),
      isUnreachable: (e: unknown) => e instanceof Error && e.message === 'unreachable',
    },
  };
}

describe('v0_35 round 10: pushing one note reports what really happened', () => {
  it('a delivered row is cleared for exactly the revision sent', async () => {
    const { deps, log } = pushDeps(() => Promise.resolve({}));
    expect(await pushOneNote(deps)).toEqual({ kind: 'pushed' });
    expect(log).toEqual(['send', 'clear@100']);
  });

  it('a 409 changes nothing locally and hands back the desktop row', async () => {
    const { deps, log } = pushDeps(() => Promise.reject(new Conflict(DESKTOP)));
    expect(await pushOneNote(deps)).toEqual({ kind: 'conflict', current: DESKTOP });
    // No clear, no overwrite: the phone's edit stays pending.
    expect(log).toEqual(['send']);
  });

  it('no desktop and other failures are not delivery', async () => {
    expect(await pushOneNote(pushDeps(() => Promise.reject(new Error('unreachable'))).deps)).toEqual({
      kind: 'unreachable',
    });
    expect((await pushOneNote(pushDeps(() => Promise.reject(new Error('500'))).deps)).kind).toBe('failed');
  });

  it('nothing pending sends nothing', async () => {
    const { deps, log } = pushDeps(() => Promise.resolve({}), null);
    expect(await pushOneNote(deps)).toEqual({ kind: 'nothing' });
    expect(log).toEqual([]);
  });
});

describe('v0_35 round 11: a 200 that kept the desktop row is a refusal, not delivery', () => {
  // The desktop's POST /objects refuses an older modifiedAt inside its upsert's WHERE and
  // answers 200 with the row it kept (`upsert_object_core` → `fetch_one`). Before round 11
  // that read as `pushed`: the flag was cleared on an edit the desktop never took.
  it('a newer, different row in the answer is a conflict and clears nothing', async () => {
    const { deps, log } = pushDeps(() => Promise.resolve(DESKTOP), PHONE_ROW);
    expect(await pushOneNote(deps)).toEqual({ kind: 'conflict', current: DESKTOP });
    expect(log).toEqual(['send']);
  });

  it('an applied push (the answer carries the sent modifiedAt) is delivery', async () => {
    const applied = { ...DESKTOP, modifiedAt: PHONE_ROW.modifiedAt, title: PHONE_ROW.title, content: PHONE_ROW.content };
    const { deps, log } = pushDeps(() => Promise.resolve(applied), PHONE_ROW);
    expect(await pushOneNote(deps)).toEqual({ kind: 'pushed' });
    expect(log).toEqual(['send', 'clear@100']);
  });

  it('a newer row that says the same thing loses nothing, so it counts as delivered', async () => {
    const same = { ...DESKTOP, title: PHONE_ROW.title, content: PHONE_ROW.content };
    expect(refusedBy(PHONE_ROW, same)).toBeNull();
    expect(await pushOneNote(pushDeps(() => Promise.resolve(same), PHONE_ROW).deps)).toEqual({ kind: 'pushed' });
  });

  it('only the title differing is still a refusal (the title would be lost)', () => {
    const titleOnly = { ...DESKTOP, content: PHONE_ROW.content };
    expect(refusedBy(PHONE_ROW, titleOnly)).toBe(titleOnly);
  });

  it('an answer that is not this note’s row is no evidence either way', () => {
    expect(refusedBy(PHONE_ROW, undefined)).toBeNull();
    expect(refusedBy(PHONE_ROW, 'ok')).toBeNull();
    expect(refusedBy(PHONE_ROW, { modifiedAt: 'soon' })).toBeNull();
    expect(refusedBy(PHONE_ROW, { ...DESKTOP, id: 'other' })).toBeNull();
    // Null and missing fields compare as "no value", not as a difference.
    expect(refusedBy({ modifiedAt: 1, title: null, content: null }, { modifiedAt: 2 })).toBeNull();
  });
});

/** The take's effects, recorded. `fetch` answers like `pushOneNoteNow`. */
function takeDeps(fetch: () => Promise<PushOneResult>, opts: { copied?: boolean } = {}) {
  const gate = createNoteWriteGate();
  const drafts = createNoteDrafts();
  const log: string[] = [];
  const applied: TesseractObject[] = [];
  const deps = {
    flushOpen: () => {
      log.push('flush');
      return Promise.resolve(true);
    },
    whenClosed: () => drafts.whenClosed('n1'),
    fetchLatest: () => {
      log.push(`fetch held=${gate.isHeld('n1')}`);
      return fetch();
    },
    applyOverPending: (row: TesseractObject) => {
      log.push(`apply ${row.content} held=${gate.isHeld('n1')}`);
      applied.push(row);
      return Promise.resolve({ local: row, copied: opts.copied ?? true });
    },
    seed: (local: TesseractObject) => log.push(`seed ${local.content}`),
    forget: () => log.push('forget'),
  };
  return { gate, drafts, log, applied, deps };
}

describe("v0_35 round 11: taking the desktop's version fetches its newest row inside the hold", () => {
  it('writes the row the desktop holds now, not the one History saw (finding 2)', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'conflict', current: NEWER }));
    const result = await takeDesktopRow(t.gate, 'n1', t.deps);
    expect(result).toEqual({ kind: 'taken', verified: true, copied: true });
    // Fetched and written while the note is held, so no pull can land in between.
    expect(t.log).toEqual(['flush', 'fetch held=true', 'apply newer desktop edit held=true', 'seed newer desktop edit']);
    expect(t.applied).toEqual([NEWER]);
    expect(takeEndsConflict(result)).toBe(true);
    // The gate holds nothing afterwards but the stamp that keeps older pages out.
    expect(t.gate.isHeld('n1')).toBe(false);
    expect(t.gate.restoreOwner('n1')).toBeNull();
  });

  it('a pull page requested before the take can no longer write over what it took', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'conflict', current: NEWER }));
    const stampBefore = t.gate.pullStamp();
    await takeDesktopRow(t.gate, 'n1', t.deps);
    const upsert = jest.fn(() => Promise.resolve(false));
    // Skipped, and its page asked for again, never written over the taken row.
    expect(await storePulledRow(t.gate, stampBefore, 'n1', upsert)).toEqual({ repull: true });
    expect(upsert).not.toHaveBeenCalled();
    // A page requested after the take is stored as usual.
    expect(await storePulledRow(t.gate, t.gate.pullStamp(), 'n1', upsert)).toEqual({ repull: false });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('a pull row arriving while the take runs is skipped and fetched again', async () => {
    let duringHold: { repull: boolean } | null = null;
    const upsert = jest.fn(() => Promise.resolve(false));
    const t = takeDeps(async () => {
      duringHold = await storePulledRow(t.gate, t.gate.pullStamp(), 'n1', upsert);
      return { kind: 'conflict', current: NEWER };
    });
    await takeDesktopRow(t.gate, 'n1', t.deps);
    expect(duringHold).toEqual({ repull: true });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('a push the desktop now takes means the phone edit landed: nothing is replaced', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'pushed' }));
    const result = await takeDesktopRow(t.gate, 'n1', t.deps);
    expect(result).toEqual({ kind: 'sent' });
    expect(t.applied).toEqual([]);
    // No verified row to seed: the note's cache is reset so it is read from the database.
    expect(t.log).toEqual(['flush', 'fetch held=true', 'forget']);
    expect(takeEndsConflict(result)).toBe(true);
  });

  it('nothing pending any more replaces nothing', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'nothing' }));
    expect(await takeDesktopRow(t.gate, 'n1', t.deps)).toEqual({ kind: 'not-pending' });
    expect(t.applied).toEqual([]);
  });

  it('an unreachable or failing desktop changes nothing and keeps the conflict open', async () => {
    const offline = takeDeps(() => Promise.resolve({ kind: 'unreachable' }));
    const r1 = await takeDesktopRow(offline.gate, 'n1', offline.deps);
    expect(r1).toEqual({ kind: 'unreachable' });
    expect(offline.applied).toEqual([]);
    expect(takeEndsConflict(r1)).toBe(false);

    const failing = takeDeps(() => Promise.resolve({ kind: 'failed', error: new Error('500') }));
    expect(await takeDesktopRow(failing.gate, 'n1', failing.deps)).toEqual({ kind: 'fetch-failed' });

    const throwing = takeDeps(() => Promise.reject(new Error('boom')));
    expect(await takeDesktopRow(throwing.gate, 'n1', throwing.deps)).toEqual({ kind: 'fetch-failed' });
    expect(throwing.applied).toEqual([]);
  });

  it('a write that fails commits nothing and releases the note', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'conflict', current: NEWER }));
    const deps = { ...t.deps, applyOverPending: () => Promise.reject(new Error('disk full')) };
    await expect(takeDesktopRow(t.gate, 'n1', deps)).rejects.toThrow('disk full');
    expect(t.log).toContain('forget');
    expect(t.gate.isHeld('n1')).toBe(false);
    expect(t.gate.restoreOwner('n1')).toBeNull();
  });

  it('reports whether the phone version was kept', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'conflict', current: NEWER }), { copied: false });
    expect(await takeDesktopRow(t.gate, 'n1', t.deps)).toEqual({ kind: 'taken', verified: true, copied: false });
  });

  it('a restore of another version running at the same time is not interrupted', async () => {
    const t = takeDeps(() => Promise.resolve({ kind: 'conflict', current: NEWER }));
    let release!: () => void;
    const restoring = t.gate.claimRestore('n1', 'v-other', () => new Promise<void>((r) => (release = r)));
    expect(await takeDesktopRow(t.gate, 'n1', t.deps)).toEqual({ kind: 'busy' });
    expect(t.applied).toEqual([]);
    release();
    await restoring;
  });

  it('every ending has its own sentence', () => {
    const results: TakeDesktopResult[] = [
      { kind: 'taken', verified: true, copied: true },
      { kind: 'taken', verified: true, copied: false },
      { kind: 'sent' },
      { kind: 'not-pending' },
      { kind: 'unreachable' },
      { kind: 'fetch-failed' },
      { kind: 'save-failed' },
      { kind: 'still-open' },
      { kind: 'busy' },
      { kind: 'writer-busy' },
    ];
    const sentences = results.map(takeDesktopMessage);
    expect(new Set(sentences).size).toBe(results.length);
    // The kept copy is promised only when it was written.
    expect(sentences[0]).toMatch(/kept on the note/);
    expect(sentences[1]).not.toMatch(/kept on the note/);
    // Every ending that changed nothing says so.
    for (const s of sentences.slice(4)) expect(s).toMatch(/[Nn]othing was (changed|replaced)|Wait for it/);
  });
});
