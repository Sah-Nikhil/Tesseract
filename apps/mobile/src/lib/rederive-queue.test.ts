import { createSerialQueue } from './rederive-queue';

describe('v0_37_1 the one re-derive queue (fix round 1, S6)', () => {
  it('v0_37_1 a later pass starts only after the earlier one ends, even if the earlier fails', async () => {
    const q = createSerialQueue();
    const log: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = q.run(async () => {
      log.push('latin planned');
      await gate;
      log.push('latin written');
      throw new Error('boom');
    });
    const second = q.run(() => {
      log.push('devanagari');
      return Promise.resolve(1);
    });
    await Promise.resolve();
    expect(log).toEqual(['latin planned']);
    release();
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBe(1);
    expect(log).toEqual(['latin planned', 'latin written', 'devanagari']);
  });
});
