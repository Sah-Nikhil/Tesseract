import type { TesseractObject } from '@tesseract/shared';

import {
  canRetryRestore,
  parseRestoredObject,
  restoreOutcomeMessage,
  restoreVersion,
  type LocalNoteState,
  type RestoreCallResult,
  type RestoreDeps,
} from './note-restore';
import { PushConflictError } from './push-one';

const RESTORED = {
  id: 'n1',
  type: 'note',
  title: 'Plan',
  content: '{"type":"doc","content":[]}',
  createdAt: 1,
  modifiedAt: 500,
} as unknown as TesseractObject;

/**
 * A fake phone + desktop. `log` records every step in order, so the tests can assert
 * the ordering the plan fixes (push before restore, the 409's row written after a 409). `notes` is what
 * each successive `loadNote` returns; the last one repeats.
 */
function harness(opts: {
  notes: (LocalNoteState | null)[];
  push?: () => Promise<void>;
  restore?: RestoreCallResult;
  written?: boolean;
  /** The local write throws (a database error). */
  writeFails?: boolean;
}) {
  const log: string[] = [];
  const reads = [...opts.notes];
  const deps: RestoreDeps = {
    loadNote: () => {
      log.push('load');
      const next = reads.length > 1 ? reads.shift() : reads[0];
      return Promise.resolve(next ?? null);
    },
    pushPending: async () => {
      log.push('push');
      await (opts.push?.() ?? Promise.resolve());
    },
    restore: (modifiedAt) => {
      log.push(`restore@${modifiedAt}`);
      return Promise.resolve(opts.restore ?? { kind: 'ok', object: RESTORED });
    },
    writeLocal: (object) => {
      log.push(`write ${object.id}`);
      if (opts.writeFails) return Promise.reject(new Error('SQLITE_IOERR'));
      const written = opts.written ?? true;
      return Promise.resolve({ written, local: written ? RESTORED : null });
    },
  };
  return { deps, log };
}

describe('v0_35 restoreVersion: push first', () => {
  it('sends unsynced edits before the restore, and restores with the modifiedAt after the push', async () => {
    const { deps, log } = harness({
      notes: [
        { modifiedAt: 100, needsPush: true },
        { modifiedAt: 120, needsPush: false },
      ],
    });
    const out = await restoreVersion(deps);
    expect(out).toEqual({ kind: 'restored', object: RESTORED, local: RESTORED });
    expect(log).toEqual(['load', 'push', 'load', 'restore@120', 'write n1']);
  });

  it('skips the push when nothing is waiting', async () => {
    const { deps, log } = harness({ notes: [{ modifiedAt: 100, needsPush: false }] });
    await restoreVersion(deps);
    expect(log).toEqual(['load', 'restore@100', 'write n1']);
  });

  it('restores nothing when the push throws', async () => {
    const { deps, log } = harness({
      notes: [{ modifiedAt: 100, needsPush: true }],
      push: () => Promise.reject(new Error('desktop unreachable')),
    });
    expect(await restoreVersion(deps)).toEqual({ kind: 'push-failed' });
    expect(log.some((l) => l.startsWith('restore'))).toBe(false);
  });

  it('v0_35 round 11: a push the desktop refused restores nothing and points to History', async () => {
    const { deps, log } = harness({
      notes: [{ modifiedAt: 100, needsPush: true }],
      push: () => Promise.reject(new PushConflictError(RESTORED)),
    });
    const out = await restoreVersion(deps);
    expect(out).toEqual({ kind: 'failed', reason: 'conflict' });
    // Never restored over (and never wrote over) an edit the desktop did not take.
    expect(log).toEqual(['load', 'push']);
    if (out.kind !== 'failed') throw new Error('unreachable');
    expect(restoreOutcomeMessage(out)).toMatch(/History/);
    // Trying the restore again cannot help: History is where the user chooses.
    expect(canRetryRestore(out)).toBe(false);
  });

  it('restores nothing when the push ran but the edit is still waiting', async () => {
    const { deps, log } = harness({
      notes: [
        { modifiedAt: 100, needsPush: true },
        { modifiedAt: 100, needsPush: true },
      ],
    });
    expect(await restoreVersion(deps)).toEqual({ kind: 'push-failed' });
    expect(log).toEqual(['load', 'push', 'load']);
  });

  it('says so when the note is not on the phone', async () => {
    const { deps, log } = harness({ notes: [null] });
    expect(await restoreVersion(deps)).toEqual({ kind: 'missing' });
    expect(log).toEqual(['load']);
  });
});

describe('v0_35 restoreVersion: the answer', () => {
  it('writes the restored row locally through the injected pull write path', async () => {
    const { deps, log } = harness({ notes: [{ modifiedAt: 100, needsPush: false }] });
    expect(await restoreVersion(deps)).toEqual({ kind: 'restored', object: RESTORED, local: RESTORED });
    expect(log[log.length - 1]).toBe('write n1');
  });

  it('reports a restore whose local write was skipped (a newer local edit) as not written', async () => {
    const { deps } = harness({ notes: [{ modifiedAt: 100, needsPush: false }], written: false });
    expect(await restoreVersion(deps)).toEqual({ kind: 'restored-not-written', object: RESTORED });
  });

  it("writes the 409's current row (the pull of that row) and offers again", async () => {
    const CURRENT = { ...RESTORED, content: 'desktop edit', modifiedAt: 900 } as TesseractObject;
    const { deps, log } = harness({
      notes: [{ modifiedAt: 100, needsPush: false }],
      restore: { kind: 'conflict', current: CURRENT },
    });
    const out = await restoreVersion(deps);
    expect(out).toEqual({ kind: 'conflict', pulled: true, local: RESTORED });
    expect(log).toEqual(['load', 'restore@100', 'write n1']);
    expect(canRetryRestore({ kind: 'conflict', pulled: true, local: null })).toBe(true);
    expect(restoreOutcomeMessage({ kind: 'conflict', pulled: true, local: null })).toMatch(/changed on your desktop/);
  });

  it("a 409 whose row can't be written still ends as a conflict, saying the copy could not be fetched", async () => {
    const { deps } = harness({
      notes: [{ modifiedAt: 100, needsPush: false }],
      restore: { kind: 'conflict', current: RESTORED },
      writeFails: true,
    });
    expect(await restoreVersion(deps)).toEqual({ kind: 'conflict', pulled: false, local: null });
    expect(restoreOutcomeMessage({ kind: 'conflict', pulled: false, local: null })).toMatch(/couldn’t be fetched/);
  });

  it('passes a desktop failure through without writing or pulling', async () => {
    for (const reason of ['offline', 'cleartext', 'not-found', 'failed', 'trashed'] as const) {
      const { deps, log } = harness({
        notes: [{ modifiedAt: 100, needsPush: false }],
        restore: { kind: 'failed', reason },
      });
      expect(await restoreVersion(deps)).toEqual({ kind: 'failed', reason });
      expect(log).toEqual(['load', 'restore@100']);
    }
  });
});

describe('v0_35 restore messages', () => {
  it('names Tailscale for the cleartext refusal and the desktop for offline', () => {
    expect(restoreOutcomeMessage({ kind: 'failed', reason: 'cleartext' })).toMatch(/Tailscale/);
    expect(restoreOutcomeMessage({ kind: 'failed', reason: 'offline' })).toMatch(/Connect to your desktop/);
    expect(restoreOutcomeMessage({ kind: 'push-failed' })).toMatch(/Nothing was restored/);
  });

  it("says a 410 restore means the desktop's Trash, not offline or a generic failure", () => {
    const message = restoreOutcomeMessage({ kind: 'failed', reason: 'trashed' });
    expect(message).toBe("This note is in the desktop's Trash. Restore it there first.");
    expect(message).not.toBe(restoreOutcomeMessage({ kind: 'failed', reason: 'offline' }));
    expect(message).not.toBe(restoreOutcomeMessage({ kind: 'failed', reason: 'failed' }));
    // Once it is out of the Trash, trying again from the phone can work.
    expect(canRetryRestore({ kind: 'failed', reason: 'trashed' })).toBe(true);
  });

  it('offers no retry for a version the desktop no longer has', () => {
    expect(canRetryRestore({ kind: 'failed', reason: 'not-found' })).toBe(false);
    expect(canRetryRestore({ kind: 'failed', reason: 'offline' })).toBe(true);
    expect(canRetryRestore({ kind: 'push-failed' })).toBe(true);
  });
});

describe('v0_35 parseRestoredObject', () => {
  it('accepts the restored note', () => {
    expect(parseRestoredObject(RESTORED, 'n1')).toBe(RESTORED);
  });

  it('refuses a row for another note, or one that is not a row', () => {
    expect(parseRestoredObject({ ...RESTORED, id: 'other' }, 'n1')).toBeNull();
    expect(parseRestoredObject({ id: 'n1' }, 'n1')).toBeNull();
    expect(parseRestoredObject({ ...RESTORED, content: 5 }, 'n1')).toBeNull();
    expect(parseRestoredObject(null, 'n1')).toBeNull();
  });
});
