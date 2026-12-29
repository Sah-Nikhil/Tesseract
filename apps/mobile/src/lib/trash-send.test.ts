import { sendTrash, TRASH_NEEDS_UPDATE, type TrashSendDeps } from './trash-send';

const run = async (due: { id: string; unsent: boolean }[], answers: Record<string, boolean | Error>) => {
  const forgotten: string[] = [];
  const asked: string[] = [];
  const deps: TrashSendDeps = {
    send: (id) => {
      asked.push(id);
      const answer = answers[id];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    forget: (id) => {
      forgotten.push(id);
      return Promise.resolve();
    },
    isTooOld: (e) => (e as Error).message === 'old',
    endsRun: (e) => (e as Error).message === 'gone',
  };
  const out = await sendTrash(due, deps).catch((e: Error) => e);
  return { out, forgotten, asked };
};
const sentBefore = (id: string) => ({ id, unsent: false });

describe('v0_45_1 telling the desktop what was deleted here', () => {
  test('v0_45_1 a delete is forgotten once the desktop took it, or no longer has the Object', async () => {
    const r = await run([sentBefore('a'), sentBefore('b')], { a: true, b: false });
    expect(r.forgotten).toEqual(['a', 'b']);
    expect(r.out).toEqual({ sent: 2, errors: [] });
  });

  test('v0_45_1 a capture the desktop has not taken yet stays deleted, or its push would bring it back', async () => {
    const r = await run([{ id: 'a', unsent: true }], { a: false });
    expect(r.forgotten).toEqual([]);
    expect(r.out).toEqual({ sent: 0, errors: [] });
  });

  test('v0_45_1 a note with an edit still waiting is trashed all the same', async () => {
    expect((await run([{ id: 'a', unsent: true }], { a: true })).forgotten).toEqual(['a']);
  });

  test('v0_45_1 an older desktop is asked once, and every delete is kept', async () => {
    const r = await run([sentBefore('a'), sentBefore('b')], { a: new Error('old'), b: true });
    expect(r.asked).toEqual(['a']);
    expect(r.forgotten).toEqual([]);
    expect(r.out).toEqual({ sent: 0, errors: [TRASH_NEEDS_UPDATE] });
  });

  test('v0_45_1 one that fails is kept and does not stop the next; no desktop ends the run', async () => {
    const r = await run([sentBefore('a'), sentBefore('b')], { a: new Error('500'), b: true });
    expect(r.forgotten).toEqual(['b']);
    const gone = await run([sentBefore('a'), sentBefore('b')], { a: new Error('gone'), b: true });
    expect(gone.out).toBeInstanceOf(Error);
    expect(gone.forgotten).toEqual([]);
  });
});
