import { sendTrash, TRASH_NEEDS_UPDATE, type DueTrash, type TrashSendDeps } from './trash-send';

const item = (id: string, over: Partial<DueTrash> = {}): DueTrash => ({ id, sendAfter: 1, unsent: false, files: false, ...over });

/** Runs the step and writes down everything it did, in order. */
const run = async (due: DueTrash[], over: { fail?: Record<string, string>; undone?: string[]; refused?: string[] } = {}) => {
  const did: string[] = [];
  const note = <T,>(what: string, value: T) => {
    did.push(what);
    return Promise.resolve(value);
  };
  const deps: TrashSendDeps = {
    wasRefused: (id) => over.refused?.includes(id) ?? false,
    keepRefusedText: (id) => note(`keep ${id}`, undefined),
    claim: (i) => note(`claim ${i.id}`, !over.undone?.includes(i.id)),
    send: (id) => {
      did.push(`send ${id}`);
      return over.fail?.[id] ? Promise.reject(new Error(over.fail[id])) : Promise.resolve();
    },
    forget: (i) => note(`forget ${i.id}`, undefined),
    isTooOld: (e) => (e as Error).message === 'old',
    endsRun: (e) => (e as Error).message === 'gone',
  };
  const out = await sendTrash(due, deps).catch((e: Error) => e);
  return { out, did };
};

describe('v0_45_1 telling the desktop what was deleted here', () => {
  test('v0_45_1 claimed before it is asked, forgotten only after the answer', async () => {
    const r = await run([item('a')]);
    expect(r.did).toEqual(['claim a', 'send a', 'forget a']);
    expect(r.out).toEqual({ sent: 1, errors: [] });
  });

  test('v0_45_1 a recording that is still only on the phone holds its delete back', async () => {
    const r = await run([item('a', { files: true }), item('b')]);
    expect(r.did).toEqual(['claim b', 'send b', 'forget b']);
  });

  test('v0_45_1 so does a row the desktop has not taken', async () => {
    expect((await run([item('a', { unsent: true })])).did).toEqual([]);
  });

  test('v0_45_1 a text the desktop refused is kept as its own Note before the delete goes', async () => {
    const r = await run([item('a', { unsent: true })], { refused: ['a'] });
    expect(r.did).toEqual(['claim a', 'keep a', 'send a', 'forget a']);
  });

  test('v0_45_1 Undo that came first wins', async () => {
    expect((await run([item('a')], { undone: ['a'] })).did).toEqual(['claim a']);
  });

  test('v0_45_1 an older desktop is asked once, and every delete is kept', async () => {
    const r = await run([item('a'), item('b')], { fail: { a: 'old' } });
    expect(r.did).toEqual(['claim a', 'send a']);
    expect(r.out).toEqual({ sent: 0, errors: [TRASH_NEEDS_UPDATE] });
  });

  test('v0_45_1 one that fails is kept and does not stop the next; no desktop ends the run', async () => {
    const r = await run([item('a'), item('b')], { fail: { a: '500' } });
    expect(r.did).toEqual(['claim a', 'send a', 'claim b', 'send b', 'forget b']);
    const gone = await run([item('a'), item('b')], { fail: { a: 'gone' } });
    expect(gone.out).toBeInstanceOf(Error);
    expect(gone.did).toEqual(['claim a', 'send a']);
  });
});
