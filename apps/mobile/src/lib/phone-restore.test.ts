import { QueryClient } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { createNoteAutosave } from './note-autosave';
import { createNoteDrafts, type NoteDrafts } from './note-drafts';
import { createNoteWriteGate, NoteRestoringError, storePulledRow, type NoteWriteGate } from './note-session';
import { titleToWrite } from './note-title-draft';
import { pullAllPages, type PullPageOf } from './pull-loop';
import { pullStart } from './pull-cursor';
import { runPhoneRestore, type PhoneRestoreDeps } from './phone-restore';
import type { LocalWrite, RestoreCallResult } from './note-restore';

const NOTE = 'n1';
const OLD = { id: NOTE, type: 'note', title: 'B', content: 'old', createdAt: 1, modifiedAt: 100 } as unknown as TesseractObject;
const NEW = { id: NOTE, type: 'note', title: 'A', content: 'restored', createdAt: 1, modifiedAt: 500 } as unknown as TesseractObject;

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let every queued promise callback run. */
async function settle(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

/** The note screen's editor: the real autosave controller over a fake WebView. */
function openEditor(
  drafts: NoteDrafts,
  opts: { write?: (body: string) => Promise<void>; readDeadlineMs?: number; stored?: string | null } = {},
) {
  const writes: string[] = [];
  // What the screen does first: decide the starting body (a kept draft, or the stored one).
  const initial = drafts.openBody(NOTE, opts.stored ?? '');
  const errors: unknown[] = [];
  let body = '';
  let reader: () => Promise<string> = () => Promise.resolve(body);
  const save = createNoteAutosave({
    noteId: NOTE,
    drafts,
    debounceMs: 600,
    readDeadlineMs: opts.readDeadlineMs,
    write:
      opts.write ??
      ((b) => {
        writes.push(b);
        return Promise.resolve();
      }),
    onSaveError: (e) => errors.push(e),
  });
  save.setRead(() => reader());
  const unmount = drafts.mount(NOTE);
  const unregister = drafts.registerFlush(NOTE, { isDirty: save.isDirty, flush: save.flushNow });
  save.saveSoon();
  return {
    initial,
    save,
    writes,
    errors,
    type: (text: string) => {
      body = text;
      save.changed();
    },
    /** The WebView's read never answers from now on. */
    freezeReads: () => {
      reader = () => new Promise<string>(() => {});
    },
    /** Each WebView read answers when the test says (round 8). */
    manualReads: () => {
      const asks: { body: string; answer: (text?: string) => void }[] = [];
      reader = () =>
        new Promise<string>((resolve) => {
          const at = body;
          asks.push({ body: at, answer: (text) => resolve(text ?? at) });
        });
      return asks;
    },
    /** What the screen's cleanup does. */
    close: () => {
      unregister();
      void save.dispose();
      unmount();
    },
  };
}

/** The note screen: while a restore owns the note, its body (and editor) unmounts. */
function closeOnRestore(gate: NoteWriteGate, close: () => void): () => void {
  let closed = false;
  return gate.subscribe(() => {
    if (!closed && gate.restoreOwner(NOTE)) {
      closed = true;
      close();
    }
  });
}

function restoreDeps(
  drafts: NoteDrafts,
  log: string[],
  over: Partial<PhoneRestoreDeps> & { restoreResult?: Promise<RestoreCallResult> } = {},
) {
  const deps: PhoneRestoreDeps = {
    flushOpen: () => drafts.flushOpen(NOTE),
    whenClosed: () => drafts.whenClosed(NOTE),
    loadNote: () => {
      log.push('load');
      return Promise.resolve({ modifiedAt: 100, needsPush: false });
    },
    pushPending: () => {
      log.push('push');
      return Promise.resolve();
    },
    restore: (modifiedAt) => {
      log.push(`restore@${modifiedAt}`);
      return over.restoreResult ?? Promise.resolve({ kind: 'ok', object: NEW });
    },
    writeLocal: (): Promise<LocalWrite> => {
      log.push('write');
      return Promise.resolve({ written: true, local: NEW });
    },
    seed: () => log.push('seed'),
    forget: () => log.push('forget'),
    ...over,
  };
  return deps;
}

const clients: QueryClient[] = [];
function queryClient(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(qc);
  return qc;
}

afterEach(() => {
  // R5-7: a cached query schedules a 5-minute GC timer; clear, or jest never exits.
  clients.splice(0).forEach((qc) => {
    qc.clear();
  });
  jest.useRealTimers();
});

describe('v0_35 the editor saves when it closes (amendment 2)', () => {
  it('writes a pending debounce at once when the editor unmounts, and whenClosed waits for it', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const write = deferred();
    const writes: string[] = [];
    const ed = openEditor(drafts, {
      write: (b) => {
        writes.push(b);
        return write.promise;
      },
    });
    ed.type('typed just before leaving');
    await settle();
    // Inside the 600 ms debounce: nothing written yet.
    expect(writes).toEqual([]);
    ed.close();
    await settle();
    expect(writes).toEqual(['typed just before leaving']);
    let closed: string | null = null;
    void drafts.whenClosed(NOTE).then((s) => {
      closed = s;
    });
    await settle();
    expect(closed).toBeNull();
    write.resolve();
    await settle();
    expect(closed).toBe('clean');
  });

  it('keeps the text when the final save fails, and the next mount saves it', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { write: () => Promise.reject(new Error('SQLITE_FULL')) });
    ed.type('do not lose me');
    await settle();
    ed.close();
    await settle();
    expect(await drafts.whenClosed(NOTE)).toBe('unsaved');
    // Reopen: the screen starts the editor from the kept text and saves it again.
    expect(drafts.unsavedBody(NOTE)?.content).toBe('do not lose me');
    const again = openEditor(drafts);
    jest.advanceTimersByTime(600);
    await settle();
    expect(again.writes).toEqual(['do not lose me']);
    expect(drafts.unsavedBody(NOTE)).toBeNull();
  });

  it('a re-render (new bridge) during a pending debounce keeps the save (R5-2)', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts);
    ed.type('half a sentence');
    await settle();
    // What the screen's every-render effect does with tentap's new bridge object.
    ed.save.setRead(() => Promise.resolve('half a sentence'));
    ed.save.setRead(() => Promise.resolve('half a sentence'));
    jest.advanceTimersByTime(600);
    await settle();
    expect(ed.writes).toEqual(['half a sentence']);
  });

  it('a WebView that never answers does not wedge closing, and the restore is refused once', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { readDeadlineMs: 100 });
    ed.freezeReads();
    ed.type('lost in a dead WebView');
    ed.close();
    jest.advanceTimersByTime(100);
    await settle();
    expect(await drafts.whenClosed(NOTE)).toBe('unsaved');
    // Opening the note again starts over, and nothing stays blocked.
    const again = openEditor(drafts);
    again.close();
    await settle();
    expect(await drafts.whenClosed(NOTE)).toBe('clean');
  });
});

describe('v0_35 the write gate (amendment 2)', () => {
  it('refuses a list rename while the restore holds the note, and waits for one already running', async () => {
    const gate = createNoteWriteGate();
    const renameRunning = deferred();
    const log: string[] = [];
    const early = gate.localWrite(NOTE, async () => {
      log.push('rename started');
      await renameRunning.promise;
      log.push('rename written');
    });
    const held = gate.hold(NOTE, () => {
      log.push('needs_push check');
      return Promise.resolve();
    });
    await settle();
    // The restore waits for the rename that was already running.
    expect(log).toEqual(['rename started']);
    // A rename made now is refused, not written around the restore.
    await expect(gate.localWrite(NOTE, () => Promise.resolve())).rejects.toBeInstanceOf(NoteRestoringError);
    renameRunning.resolve();
    await Promise.all([early, held]);
    expect(log).toEqual(['rename started', 'rename written', 'needs_push check']);
    // Released: writes go through again.
    await expect(gate.localWrite(NOTE, () => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('releases the hold when the restore throws', async () => {
    const gate = createNoteWriteGate();
    await expect(gate.hold(NOTE, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.isHeld(NOTE)).toBe(false);
  });

  it('a pull page in flight during and after a restore never writes the older row, and asks again', async () => {
    const gate = createNoteWriteGate();
    const upserts: string[] = [];
    const upsert = (label: string) => () => {
      upserts.push(label);
      return Promise.resolve(false);
    };
    // A page requested before the restore.
    const staleStamp = gate.pullStamp();
    const release = deferred();
    const held = gate.hold(NOTE, async () => {
      // During the restore: skipped, page asked for again.
      expect(await storePulledRow(gate, staleStamp, NOTE, upsert('during'))).toEqual({ repull: true });
      await release.promise;
      gate.markChanged(NOTE);
    });
    await settle();
    release.resolve();
    await held;
    // After the restore wrote the note: the same old page still can't write it.
    expect(await storePulledRow(gate, staleStamp, NOTE, upsert('after'))).toEqual({ repull: true });
    // Other notes on that page are untouched.
    expect(await storePulledRow(gate, staleStamp, 'other', upsert('other note'))).toEqual({ repull: false });
    // A page requested after the restore applies.
    expect(await storePulledRow(gate, gate.pullStamp(), NOTE, upsert('fresh'))).toEqual({ repull: false });
    expect(upserts).toEqual(['other note', 'fresh']);
  });
});

describe('v0_35 a restore runs only with the editor closed (amendment 2)', () => {
  it('closes the editor, waits for its final save, then checks, pushes and restores', async () => {
    jest.useFakeTimers();
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const ed = openEditor(drafts, {
      write: (b) => {
        log.push(`save ${b}`);
        return Promise.resolve();
      },
    });
    const stop = closeOnRestore(gate, ed.close);
    ed.type('last words');
    await settle();
    const result = await runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, log));
    stop();
    expect(result).toEqual({ kind: 'restored', object: NEW, verified: true });
    expect(log).toEqual(['save last words', 'load', 'restore@100', 'write', 'seed']);
    expect(gate.isHeld(NOTE)).toBe(false);
    expect(gate.restoreOwner(NOTE)).toBeNull();
  });

  it('stops before sending when the final save fails, with the draft kept for reopening', async () => {
    jest.useFakeTimers();
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const ed = openEditor(drafts, { write: () => Promise.reject(new Error('SQLITE_BUSY')) });
    const stop = closeOnRestore(gate, ed.close);
    ed.type('unsaved words');
    await settle();
    const result = await runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, log));
    stop();
    expect(result).toEqual({ kind: 'save-failed' });
    // Nothing sent; the note's cache is reset so the reopened body reads the database.
    expect(log).toEqual(['forget']);
    expect(gate.isHeld(NOTE)).toBe(false);
    expect(drafts.unsavedBody(NOTE)?.content).toBe('unsaved words');
  });

  it('stops before sending when the editor never closes, leaving nothing held', async () => {
    jest.useFakeTimers();
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    openEditor(drafts); // never closed
    const result = runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, log), 1000);
    await settle();
    jest.advanceTimersByTime(1000);
    expect(await result).toEqual({ kind: 'still-open' });
    expect(log).toEqual(['forget']);
    expect(gate.isHeld(NOTE)).toBe(false);
    expect(gate.restoreOwner(NOTE)).toBeNull();
  });

  it('joins a reopened screen, refuses another version, and holds pulls until done', async () => {
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const answer = deferred<RestoreCallResult>();
    const deps = restoreDeps(drafts, log, { restoreResult: answer.promise });
    const first = runPhoneRestore(gate, NOTE, 'v1', deps);
    await settle();
    expect(gate.isHeld(NOTE)).toBe(true);
    const rejoined = runPhoneRestore(gate, NOTE, 'v1', deps);
    expect(await runPhoneRestore(gate, NOTE, 'v2', deps)).toEqual({ kind: 'busy' });
    answer.resolve({ kind: 'ok', object: NEW });
    const [a, b] = await Promise.all([first, rejoined]);
    expect(a).toEqual(b);
    expect(log.filter((l) => l.startsWith('restore'))).toHaveLength(1);
  });

  it('seeds the verified row, or forgets the cached one, in a real QueryClient', async () => {
    const qc = queryClient();
    qc.setQueryDefaults(['note', NOTE], { queryFn: () => Promise.reject(new Error('getDb failed')) });
    qc.setQueryData(['note', NOTE], OLD);
    // TanStack swallows a failed refetch and keeps the old row: never rely on it.
    await expect(qc.refetchQueries({ queryKey: ['note', NOTE], type: 'all' })).resolves.toBeUndefined();
    expect(qc.getQueryData(['note', NOTE])).toEqual(OLD);

    const cache = {
      seed: (local: TesseractObject) => qc.setQueryData(['note', NOTE], local),
      forget: () => qc.removeQueries({ queryKey: ['note', NOTE], exact: true }),
    };
    const drafts = createNoteDrafts();
    const gate = createNoteWriteGate();
    // The read-back failed: the old row must not stay for the next mount.
    const unverified = await runPhoneRestore(gate, NOTE, 'v1', {
      ...restoreDeps(drafts, []),
      ...cache,
      writeLocal: () => Promise.resolve({ written: true, local: null }),
    });
    expect(unverified).toEqual({ kind: 'restored', object: NEW, verified: false });
    expect(qc.getQueryData(['note', NOTE])).toBeUndefined();

    qc.setQueryData(['note', NOTE], OLD);
    await runPhoneRestore(gate, NOTE, 'v1', { ...restoreDeps(drafts, []), ...cache });
    expect(qc.getQueryData(['note', NOTE])).toEqual(NEW);
  });

  it('a 409 writes the current row under the hold and marks the note changed for pulls', async () => {
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const stamp = gate.pullStamp();
    const result = await runPhoneRestore(
      gate,
      NOTE,
      'v1',
      restoreDeps(drafts, log, { restoreResult: Promise.resolve({ kind: 'conflict', current: OLD }) }),
    );
    expect(result).toEqual({ kind: 'conflict', pulled: true, local: NEW });
    expect(log).toEqual(['load', 'restore@100', 'write', 'seed']);
    expect(await storePulledRow(gate, stamp, NOTE, () => Promise.resolve(false))).toEqual({ repull: true });
  });
});

describe('v0_35 title after a restore (final review F5)', () => {
  it('a fresh mount has no draft, so focus and blur without typing write nothing', () => {
    const drafts = createNoteDrafts();
    // Renamed to B and saved before the restore: the draft was cleared.
    const rev = drafts.setTitle(NOTE, 'B');
    drafts.titleSaved(NOTE, rev);
    // After the restore the title field mounts fresh: no draft, the row says A.
    const draft = drafts.unsavedTitle(NOTE)?.value ?? null;
    expect(draft).toBeNull();
    expect(titleToWrite(draft, 'A')).toEqual({ write: false });
  });

  it('still saves a title typed after the restore, and an unsaved title blocks the restore', async () => {
    expect(titleToWrite('C', 'A')).toEqual({ write: true, title: 'C' });
    expect(titleToWrite('A', 'A')).toEqual({ write: false });
    expect(titleToWrite('', 'A')).toEqual({ write: true, title: null });
    const drafts = createNoteDrafts();
    drafts.setTitle(NOTE, 'failed to save');
    expect(await drafts.whenClosed(NOTE)).toBe('unsaved');
  });
});

describe('v0_35 round 7: a restore that changes nothing never remounts from a stale cache (N1)', () => {
  it('resets the cached row before the claim ends, so the body mounts from a database read', async () => {
    const qc = queryClient();
    // The cache holds C1 (fetched when History opened); the database holds C2 (the closing
    // editor's last save). The desktop is unreachable, so the push fails.
    const C1 = { ...OLD, content: 'C1' } as TesseractObject;
    qc.setQueryData(['note', NOTE], C1);
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const atRelease: unknown[] = [];
    gate.subscribe(() => {
      if (!gate.restoreOwner(NOTE)) atRelease.push(qc.getQueryData(['note', NOTE]));
    });
    const result = await runPhoneRestore(gate, NOTE, 'v1', {
      ...restoreDeps(drafts, []),
      loadNote: () => Promise.resolve({ modifiedAt: 100, needsPush: true }),
      pushPending: () => Promise.reject(new Error('desktop unreachable')),
      seed: (local) => qc.setQueryData(['note', NOTE], local),
      forget: () => void qc.resetQueries({ queryKey: ['note', NOTE], exact: true }),
    });
    expect(result).toEqual({ kind: 'push-failed' });
    // When the note screen mounts its body again, C1 is gone: it shows Loading until the
    // database read (C2) lands.
    expect(atRelease[0]).toBeUndefined();
    expect(qc.getQueryData(['note', NOTE])).toBeUndefined();
  });

  it('resets it for every ending without a verified row, and never after seeding one', async () => {
    const endings: Partial<PhoneRestoreDeps>[] = [
      { restore: () => Promise.resolve({ kind: 'failed', reason: 'offline' }) },
      { restore: () => Promise.resolve({ kind: 'failed', reason: 'trashed' }) },
      { loadNote: () => Promise.resolve(null) },
      { whenClosed: () => Promise.resolve('unsaved') },
    ];
    for (const over of endings) {
      const log: string[] = [];
      await runPhoneRestore(createNoteWriteGate(), NOTE, 'v1', { ...restoreDeps(createNoteDrafts(), log), ...over });
      expect(log).toContain('forget');
    }
    const log: string[] = [];
    await runPhoneRestore(createNoteWriteGate(), NOTE, 'v1', restoreDeps(createNoteDrafts(), log));
    expect(log).toContain('seed');
    expect(log).not.toContain('forget');
  });
});

describe('v0_35 round 7: a kept draft never silently replaces a newer edit (N4)', () => {
  it('sets aside a draft typed over a body that has since changed, and saves nothing', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S1', write: () => Promise.reject(new Error('SQLITE_FULL')) });
    ed.type('my old words');
    await settle();
    ed.close();
    await settle();
    // Meanwhile a sync brought a newer desktop edit: the stored body is now S2.
    const again = openEditor(drafts, { stored: 'S2' });
    expect(again.initial).toBe('S2');
    expect(drafts.setAsideBody(NOTE)).toBe('my old words');
    expect(drafts.unsavedBody(NOTE)).toBeNull();
    jest.advanceTimersByTime(600);
    await settle();
    expect(again.writes).toEqual([]);
    // The user discards it (or uses it): it goes, and nothing blocks a restore.
    drafts.clearSetAside(NOTE);
    again.close();
    expect(await drafts.whenClosed(NOTE)).toBe('clean');
  });

  it('still applies a draft typed over the same stored body', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S1', write: () => Promise.reject(new Error('SQLITE_FULL')) });
    ed.type('my words');
    await settle();
    ed.close();
    await settle();
    const again = openEditor(drafts, { stored: 'S1' });
    expect(again.initial).toBe('my words');
    expect(drafts.setAsideBody(NOTE)).toBeNull();
    jest.advanceTimersByTime(600);
    await settle();
    expect(again.writes).toEqual(['my words']);
  });

  it('a save moves the base, so the next kept draft is checked against the saved body', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    let fail = false;
    const ed = openEditor(drafts, {
      stored: 'S1',
      write: () => (fail ? Promise.reject(new Error('SQLITE_FULL')) : Promise.resolve()),
    });
    ed.type('saved once');
    await settle();
    jest.advanceTimersByTime(600);
    await settle();
    fail = true;
    ed.type('saved once, then more');
    await settle();
    ed.close();
    await settle();
    // Reopened on the body it saved: the later draft applies.
    expect(openEditor(drafts, { stored: 'saved once' }).initial).toBe('saved once, then more');
  });
});

describe('v0_35 round 7: the module maps stay small (N5)', () => {
  it('the gate keeps no entry for pulled rows or plain writes, only for restored notes', async () => {
    const gate = createNoteWriteGate();
    const stamp = gate.pullStamp();
    for (let i = 0; i < 50; i++) {
      await storePulledRow(gate, stamp, `row-${i}`, () => Promise.resolve(false));
    }
    await gate.localWrite('w', () => Promise.resolve());
    expect(gate.restoreOwner('never-seen')).toBeNull();
    expect(gate.isHeld('never-seen')).toBe(false);
    expect(gate.size()).toBe(0);
    await runPhoneRestore(gate, NOTE, 'v1', restoreDeps(createNoteDrafts(), []));
    // Kept: its restore stamp keeps older pull pages out.
    expect(gate.size()).toBe(1);
    await runPhoneRestore(gate, 'refused', 'v1', {
      ...restoreDeps(createNoteDrafts(), []),
      restore: () => Promise.resolve({ kind: 'failed', reason: 'offline' }),
    });
    // An interrupted request may have changed the desktop, so its snapshot fence stays.
    expect(gate.size()).toBe(2);
  });

  it('the draft store forgets a note once it is closed with nothing unsaved', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S1' });
    ed.type('words');
    await settle();
    ed.close();
    await settle();
    expect(drafts.size()).toBe(0);
    expect(drafts.unsavedBody(NOTE)).toBeNull();
    expect(drafts.size()).toBe(0);
    const failing = openEditor(drafts, { stored: 'S1', write: () => Promise.reject(new Error('x')) });
    failing.type('kept');
    await settle();
    failing.close();
    await settle();
    expect(drafts.size()).toBe(1);
  });
});

describe('v0_35 round 8: no stale WebView reply is ever saved (R6-1)', () => {
  it('drops an older reply that arrives after a newer one (reversed order)', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S', readDeadlineMs: 100 });
    const asks = ed.manualReads();
    ed.type('A');
    jest.advanceTimersByTime(100); // read of A times out, still unanswered
    await settle();
    ed.type('AB');
    await settle();
    expect(asks.map((a) => a.body)).toEqual(['A', 'AB']);
    asks[1].answer();
    await settle();
    jest.advanceTimersByTime(600);
    await settle();
    expect(ed.writes).toEqual(['AB']);
    // The slow reply for A lands last: it must not become the newest draft or be saved.
    asks[0].answer();
    await settle();
    jest.advanceTimersByTime(600);
    await settle();
    expect(ed.writes).toEqual(['AB']);
    expect(drafts.unsavedBody(NOTE)).toBeNull();
  });

  it('a reply after the editor closed, a restore and a remount is never saved, only offered', async () => {
    jest.useFakeTimers();
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S', readDeadlineMs: 100 });
    const asks = ed.manualReads();
    ed.type('typed before the WebView stalled');
    ed.close();
    jest.advanceTimersByTime(100);
    await settle();
    // The restore happened meanwhile; the note mounts fresh on the restored body.
    const again = openEditor(drafts, { stored: 'RESTORED' });
    asks[0].answer();
    await settle();
    jest.advanceTimersByTime(600);
    await settle();
    expect(ed.writes).toEqual([]);
    expect(again.writes).toEqual([]);
    expect(drafts.unsavedBody(NOTE)).toBeNull();
    expect(drafts.setAsideBody(NOTE)).toBe('typed before the WebView stalled');
  });
});

describe('v0_35 round 8: leaving waits for the latest text (R6-2)', () => {
  it('a change during an outstanding read is read and saved before the editor goes', async () => {
    const drafts = createNoteDrafts();
    const ed = openEditor(drafts, { stored: 'S' });
    const asks = ed.manualReads();
    ed.type('A');
    ed.type('AB'); // while the read of A is still out
    expect(drafts.hasOpenWork(NOTE)).toBe(true);
    // Leaving: the screen's beforeRemove runs the handshake, the WebView still mounted.
    const leaving = drafts.flushOpen(NOTE);
    asks[0].answer();
    await settle();
    expect(asks.map((a) => a.body)).toEqual(['A', 'AB']);
    asks[1].answer();
    expect(await leaving).toBe(true);
    ed.close();
    await settle();
    expect(ed.writes[ed.writes.length - 1]).toBe('AB');
    expect(await drafts.whenClosed(NOTE)).toBe('clean');
  });

  it('a restore runs the same handshake before it closes the editor', async () => {
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const ed = openEditor(drafts, {
      stored: 'S',
      write: (b) => {
        log.push(`save ${b}`);
        return Promise.resolve();
      },
    });
    const asks = ed.manualReads();
    const stop = closeOnRestore(gate, ed.close);
    ed.type('A');
    ed.type('AB');
    const result = runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, log));
    await settle();
    asks[0].answer();
    await settle();
    asks[1].answer();
    expect(await result).toEqual({ kind: 'restored', object: NEW, verified: true });
    stop();
    expect(log).toEqual(['save AB', 'load', 'restore@100', 'write', 'seed']);
  });
});

describe('v0_35 round 8: a skipped row inside a tied watermark comes back (R6-3)', () => {
  type Row = { id: string; w: number };
  /** The desktop's `GET /objects` paging (ADR-0028 D4): `(w, id)` order, `since` exclusive
   *  without an id, inclusive of the tie after `sinceId` with one. */
  function server(rows: Row[], limit: number) {
    return (since: number, sinceId: string): Promise<PullPageOf<Row>> => {
      const after = rows
        .filter((r) => (sinceId ? r.w > since || (r.w === since && r.id > sinceId) : r.w > since))
        .sort((a, b) => a.w - b.w || (a.id < b.id ? -1 : 1));
      const page = after.slice(0, limit);
      const more = after.length > limit;
      const last = page[page.length - 1];
      return Promise.resolve({
        objects: page,
        serverTime: 1000,
        nextCursor: more && last ? last.w : null,
        nextCursorId: more && last ? last.id : null,
      });
    };
  }

  it('a tie spanning two pages, a later tied row skipped, cursor committed, next run gets it', async () => {
    const rows: Row[] = [
      { id: 'a', w: 10 },
      { id: 'b', w: 10 },
      { id: 'c', w: 10 },
      { id: 'd', w: 20 },
    ];
    const fetchPage = server(rows, 2);
    const stored: string[] = [];
    // Run 1: page 2 starts inside the tie at w=10 (after 'b'); 'c' is held by a restore.
    const run1 = await pullAllPages({
      since: 0,
      fetchPage,
      store: (r) => {
        if (r.id === 'c') return Promise.resolve(true);
        stored.push(r.id);
        return Promise.resolve(false);
      },
    });
    expect(stored).toEqual(['a', 'b', 'd']);
    // Commit: cursor = serverTime, repair point kept. Run 2 starts with no id (D5).
    const run2Stored: string[] = [];
    await pullAllPages({
      since: pullStart(run1.serverTime ?? 0, run1.repullFrom),
      fetchPage,
      store: (r) => {
        run2Stored.push(r.id);
        return Promise.resolve(false);
      },
    });
    expect(run2Stored).toContain('c');
  });

  it('a page that began at a plain watermark keeps that watermark as its repair point', async () => {
    const rows: Row[] = [
      { id: 'a', w: 10 },
      { id: 'b', w: 20 },
    ];
    const run = await pullAllPages({ since: 5, fetchPage: server(rows, 5), store: () => Promise.resolve(true) });
    expect(run.repullFrom).toBe(5);
  });
});

describe('v0_35 round 8: title saves land in order (R6-4)', () => {
  it('a newer title never ends up older: saves run one at a time, each on the newest draft', async () => {
    const drafts = createNoteDrafts();
    drafts.openTitle(NOTE, 'start');
    const order: string[] = [];
    const firstWrite = deferred();
    let calls = 0;
    const write = async (title: string | null) => {
      calls += 1;
      order.push(`start ${title}`);
      if (calls === 1) await firstWrite.promise;
      order.push(`done ${title}`);
    };
    drafts.setTitle(NOTE, 'A');
    const a = drafts.saveTitle(NOTE, write);
    await settle();
    drafts.setTitle(NOTE, 'B');
    const b = drafts.saveTitle(NOTE, write);
    await settle();
    // B waits for A; it does not start (and so cannot finish) first.
    expect(order).toEqual(['start A']);
    firstWrite.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['start A', 'done A', 'start B', 'done B']);
    expect(drafts.unsavedTitle(NOTE)).toBeNull();
  });

  it('blur then unmount writes the title once', async () => {
    const drafts = createNoteDrafts();
    drafts.openTitle(NOTE, 'start');
    const writes: (string | null)[] = [];
    const write = (t: string | null) => {
      writes.push(t);
      return Promise.resolve();
    };
    drafts.setTitle(NOTE, 'Renamed');
    await Promise.all([drafts.saveTitle(NOTE, write), drafts.saveTitle(NOTE, write)]);
    expect(writes).toEqual(['Renamed']);
  });

  it('a failed title save keeps the newest draft for the next try', async () => {
    const drafts = createNoteDrafts();
    drafts.openTitle(NOTE, 'start');
    drafts.setTitle(NOTE, 'Kept');
    expect(await drafts.saveTitle(NOTE, () => Promise.reject(new Error('SQLITE_BUSY')))).toBe(false);
    expect(drafts.unsavedTitle(NOTE)?.value).toBe('Kept');
  });
});

describe('v0_35 round 8: a stuck write never wedges the note (R6-5)', () => {
  it('gives up before anything is sent when a running write does not finish, then works once it does', async () => {
    jest.useFakeTimers();
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const stuck = deferred();
    const rename = gate.localWrite(NOTE, () => stuck.promise);
    const result = runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, log), 15_000, 50);
    await settle();
    jest.advanceTimersByTime(50);
    expect(await result).toEqual({ kind: 'writer-busy' });
    expect(log).toEqual(['forget']);
    expect(gate.isHeld(NOTE)).toBe(false);
    expect(gate.restoreOwner(NOTE)).toBeNull();
    // Late completion of the stuck write: no error, and the next restore goes through.
    stuck.resolve();
    await rename;
    jest.useRealTimers();
    expect(await runPhoneRestore(gate, NOTE, 'v1', restoreDeps(drafts, []))).toMatchObject({ kind: 'restored' });
  });

  it("the restore's own push may write the held note; another sync write is waited for", async () => {
    const gate = createNoteWriteGate();
    const ran: string[] = [];
    await gate.hold(NOTE, async () => {
      await gate.syncWrite(NOTE, () => {
        ran.push('own push 409 row');
        return Promise.resolve();
      });
    });
    const slow = deferred();
    const syncing = gate.syncWrite(NOTE, () => slow.promise.then(() => void ran.push('sync write')));
    const held = gate.hold(NOTE, () => {
      ran.push('restore steps');
      return Promise.resolve();
    });
    await settle();
    expect(ran).toEqual(['own push 409 row']);
    slow.resolve();
    await Promise.all([syncing, held]);
    expect(ran).toEqual(['own push 409 row', 'sync write', 'restore steps']);
  });
});
