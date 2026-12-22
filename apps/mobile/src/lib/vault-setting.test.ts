import { createSyncedSettingStore } from './synced-setting';
import { createVaultSettingStore, type VaultSettingContext } from './vault-setting';

test('pending records survive restart and legacy pending is quarantined across Vaults', async () => {
  const records = new Map<string, string>([['setting', JSON.stringify({ value: 'legacy', pending: true, changedAt: 50 })]]);
  let scope = 'a';
  const context: VaultSettingContext = { get: () => scope, ready: async () => {}, scopeForChoice: () => Promise.resolve(scope), subscribe: () => () => {} };
  const storage = { read: (key: string) => Promise.resolve(records.get(key) ?? null), write: (key: string, value: string) => { records.set(key, value); return Promise.resolve(); } };
  const create = () => createVaultSettingStore((s) => createSyncedSettingStore((v) => typeof v === 'string' ? v : 'default', s), storage, 'setting', context);
  let store = create();
  await store.ready();
  expect(store.get()).toEqual({ value: 'legacy', pending: false, changedAt: 50 });
  await store.choose('chosen');
  await Promise.resolve();
  await Promise.resolve();
  store = create();
  await store.ready();
  expect(store.get()).toMatchObject({ value: 'chosen', pending: true });
  scope = 'b';
  await store.ready();
  expect(store.get()).toEqual({ value: 'legacy', pending: false, changedAt: 50 });
  expect(await store.forScope('b').learn(undefined, 0)).toBeNull();
  scope = 'a';
  expect(store.get()).toMatchObject({ value: 'chosen' });
});

test('late hydration stays bound to its original Vault', async () => {
  let scope = 'a';
  let finish!: (value: string | null) => void;
  const delayed = new Promise<string | null>((resolve) => { finish = resolve; });
  const context: VaultSettingContext = { get: () => scope, ready: async () => {}, scopeForChoice: () => Promise.resolve(scope), subscribe: () => () => {} };
  const store = createVaultSettingStore((s) => createSyncedSettingStore((v) => typeof v === 'string' ? v : 'default', s), {
    read: async (key) => key === 'setting.vault.a' ? delayed : null,
    write: async () => {},
  }, 'setting', context);
  const old = store.forScope('a').ready();
  scope = 'b';
  await store.ready();
  finish(JSON.stringify({ value: 'old', pending: true, changedAt: 100 }));
  await old;
  expect(store.get()).toMatchObject({ value: 'default' });
  expect(store.forScope('a').get().pending).toBe(true);
});


 test('failed storage reads retry and restore pending settings', async () => {
  const records = new Map([['setting.vault.a', JSON.stringify({ value: 'chosen', pending: true, changedAt: 100 })]]);
  let attempts = 0;
  const context: VaultSettingContext = { get: () => 'a', ready: () => Promise.resolve(), scopeForChoice: () => Promise.resolve('a'), subscribe: () => () => {} };
  const store = createVaultSettingStore((s) => createSyncedSettingStore((v) => typeof v === 'string' ? v : 'default', s), {
    read: (key) => ++attempts === 1 ? Promise.reject(new Error('temporary')) : Promise.resolve(records.get(key) ?? null),
    write: () => Promise.resolve(),
  }, 'setting', context);
  await store.ready();
  expect(store.forScope('a').isHydrated()).toBe(false);
  await store.ready();
  expect(store.forScope('a').isHydrated()).toBe(true);
  expect(store.get()).toMatchObject({ value: 'chosen', pending: true });
});
