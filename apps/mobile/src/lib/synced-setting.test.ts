import { parsePartialAcceptAfter, type PartialAcceptAfter } from '@tesseract/shared';

import {
  afterSettingSend,
  createSyncedSettingStore,
  parseStoredSetting,
  reconcileSetting,
  serialiseSetting,
  type SettingState,
} from './synced-setting';

// v0.37 (ADR-0058, 2026-12-08): the incomplete-transcript threshold rides the transcription
// mode's sync rules. These pin them for this setting.

const parse = parsePartialAcceptAfter;
const local = (value: PartialAcceptAfter, pending: boolean, changedAt: number): SettingState<PartialAcceptAfter> => ({
  value,
  pending,
  changedAt,
});

describe('v0_37 the synced incomplete-transcript threshold', () => {
  test('v0_37 the desktop value is adopted unless this phone holds a newer change; a tie goes to the phone', () => {
    expect(reconcileSetting(local('24h', false, 0), '3d', parse, 50)).toEqual({ state: local('3d', false, 50), send: null });
    expect(reconcileSetting(local('1h', true, 100), '3d', parse, 50).send).toBe('1h');
    expect(reconcileSetting(local('1h', true, 50), '3d', parse, 50).send).toBe('1h');
    expect(reconcileSetting(local('1h', true, 10), '3d', parse, 50)).toEqual({ state: local('3d', false, 50), send: null });
    // An older desktop sends nothing: keep, and send a pending change.
    expect(reconcileSetting(local('6h', true, 10), undefined, parse).send).toBe('6h');
    // An unknown value from the desktop reads as the default.
    expect(reconcileSetting(local('6h', false, 0), 'fortnight', parse, 9).state.value).toBe('24h');
  });

  test('v0_37 a sent change adopts the value the desktop kept', () => {
    expect(afterSettingSend(local('1h', true, 5), '1h', { ok: true, stored: { value: '1h', changedAt: 5 } })).toEqual(local('1h', false, 5));
    expect(afterSettingSend(local('1h', true, 5), '1h', { ok: true, stored: { value: 'never', changedAt: 9 } })).toEqual(
      local('never', false, 9),
    );
    expect(afterSettingSend(local('1h', true, 5), '1h', { ok: false })).toEqual(local('1h', true, 5));
  });

  test('v0_37 the store persists a choice, and ignores a /health answer asked before it', async () => {
    let stored: string | null = serialiseSetting(local('6h', false, 3));
    const store = createSyncedSettingStore<PartialAcceptAfter>(parse, {
      read: () => Promise.resolve(stored),
      write: (v) => {
        stored = v;
        return Promise.resolve();
      },
    }, () => 1000);
    await store.ready();
    expect(store.get().value).toBe('6h');
    const before = store.epoch();
    store.choose('never');
    expect(store.get()).toEqual(local('never', true, 1000));
    expect(parseStoredSetting(stored, parse)).toEqual(local('never', true, 1000));
    // A probe sent before the choice: its answer must not undo it (it sends the change instead).
    expect(await store.learn('3d', before, 999)).toBe('never');
    store.sent('never', { ok: true, stored: { value: 'never', changedAt: 1000 } });
    expect(store.get().pending).toBe(false);
  });
});
