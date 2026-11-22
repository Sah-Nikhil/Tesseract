import type { TesseractObject } from '@tesseract/shared';

import { createNoteDrafts } from './note-drafts';
import { createNoteWriteGate } from './note-session';
import { pushOneNote } from './push-one';
import { takeDesktopRow } from './take-desktop-row';

const DESKTOP = {
  id: 'n1',
  type: 'note',
  title: 'T',
  content: 'desktop edit',
  createdAt: 1,
  modifiedAt: 900,
} as unknown as TesseractObject;

class Conflict extends Error {
  constructor(public current: TesseractObject) {
    super('409');
  }
}

function pushDeps(send: () => Promise<unknown>, pending: { id: string; modifiedAt: number } | null = { id: 'n1', modifiedAt: 100 }) {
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

describe("v0_35 round 10: taking the desktop's version keeps the phone's text", () => {
  it('writes the desktop row under the hold and sets the phone body aside for the note', async () => {
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const log: string[] = [];
    const result = await takeDesktopRow(gate, 'n1', DESKTOP, {
      flushOpen: () => {
        log.push('flush');
        return Promise.resolve(true);
      },
      whenClosed: () => drafts.whenClosed('n1'),
      applyOverPending: (row) => {
        log.push(`apply ${row.content} held=${gate.isHeld('n1')}`);
        return Promise.resolve({ written: true, local: row, phoneContent: 'phone edit' });
      },
      keepAside: (content) => drafts.keepAside('n1', content),
      seed: () => log.push('seed'),
      forget: () => log.push('forget'),
    });
    expect(result).toMatchObject({ kind: 'restored', verified: true });
    expect(log).toEqual(['flush', 'apply desktop edit held=true', 'seed']);
    // The note opens on the desktop's text and offers the phone's.
    expect(drafts.openBody('n1', 'desktop edit')).toBe('desktop edit');
    expect(drafts.setAsideBody('n1')).toBe('phone edit');
  });

  it('keeps nothing aside when the phone body already equals the desktop one', async () => {
    const drafts = createNoteDrafts();
    await takeDesktopRow(createNoteWriteGate(), 'n1', DESKTOP, {
      flushOpen: () => Promise.resolve(true),
      whenClosed: () => drafts.whenClosed('n1'),
      applyOverPending: (row) => Promise.resolve({ written: true, local: row, phoneContent: 'desktop edit' }),
      keepAside: (content) => drafts.keepAside('n1', content),
      seed: () => {},
      forget: () => {},
    });
    expect(drafts.setAsideBody('n1')).toBeNull();
  });
});
