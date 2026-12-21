// v0.30.2: the ordering the gray-screen fix rests on. SecureStore is the system boundary
// and the only thing mocked; the store's own logic runs for real.
// `mock`-prefixed: jest hoists the factory above this line and only lets it reach
// variables named that way.
const mockMemory = new Map<string, string>();
let mockCommittedPairing: string | null = null;
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(mockMemory.get(k) ?? null)),
  setItemAsync: jest.fn((k: string, v: string) => Promise.resolve(void mockMemory.set(k, v))),
  deleteItemAsync: jest.fn((k: string) => Promise.resolve(void mockMemory.delete(k))),
}));
jest.mock('../db/vault-switch', () => ({
  checkpointPairing: jest.fn(() => Promise.resolve()),
  getPairingReceipt: jest.fn(() => Promise.resolve(mockCommittedPairing)),
  commitVaultIdChange: jest.fn((_oldId: string, _newId: string, receipt: string) => {
    mockCommittedPairing = receipt;
    return Promise.resolve();
  }),
  commitVaultPairing: jest.fn((_vaultId: string, _keepUnsent: boolean | null, deviceId: string) => {
    mockCommittedPairing = deviceId;
    return Promise.resolve();
  }),
  pairingWasCommitted: jest.fn((deviceId: string) => Promise.resolve(deviceId === mockCommittedPairing)),
}));
jest.mock('./uuid', () => ({ uuidv7: jest.fn(() => 'remint-receipt') }));

const info = {
  tsAddr: '100.64.0.1',
  lanAddr: null,
  port: 7414,
  vaultId: 'vault-a',
  token: 'tok',
  deviceId: 'dev-1',
  desktopName: null,
};

// The store is module state, so each test gets its own copy of the module.
// (`import()` needs --experimental-vm-modules in this jest setup, so jest's own loader.)
function freshStore(): Promise<typeof import('./pairing-store')> {
  mockMemory.clear();
  let store: typeof import('./pairing-store') | undefined;
  jest.isolateModules(() => {
    store = jest.requireActual<typeof import('./pairing-store')>('./pairing-store');
  });
  return Promise.resolve(store!);
}

describe('v0_30_2 pairing-store publishes synchronously', () => {
  it('is paired the moment savePairing resolves, with no second read', async () => {
    const store = await freshStore();
    await store.loadPairing(); // first read: nothing stored
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: false, reason: null });

    await store.savePairing(info);
    // pairing.tsx navigates to the tabs right after this await. The gate must already
    // see "paired" here, or it redirects back and unmounts the navigator.
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  it('listeners observe the new state, not the old one', async () => {
    const store = await freshStore();
    await store.loadPairing();
    const seen: (boolean | null)[] = [];
    store.subscribePairing(() => seen.push(store.getPairingSnapshot().paired));
    await store.savePairing(info);
    await store.clearPairing();
    expect(seen).toEqual([true, false]);
  });

  it('a clear after a pair reads as revoked, so the screen can say why', async () => {
    const store = await freshStore();
    await store.savePairing(info);
    await store.clearPairing();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'revoked' });
  });

  it('an unreadable keystore resolves as not paired instead of spinning forever', async () => {
    const store = await freshStore();
    store.markPairingUnreadable();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: false, reason: null });
  });

  it("the phone's own Disconnect is recorded as such, not as a revoke (v0.30.3)", async () => {
    const store = await freshStore();
    await store.savePairing(info);
    await store.clearPairing('disconnected', store.getCredentialGeneration());
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'disconnected' });
    expect(mockMemory.size).toBe(0);
  });
});

describe('v0_37_1 manual Disconnect clears only its own pairing', () => {
  const pairingB = { ...info, token: 'tok-b', vaultId: 'vault-b', deviceId: 'dev-2' };

  it('keeps pairing B when a successful Disconnect for pairing A completes late', async () => {
    const store = await freshStore();
    await store.savePairing(info);
    const generation = store.getCredentialGeneration();
    await store.savePairing(pairingB);
    const revision = store.getPairingRevision();

    await store.clearPairing('disconnected', generation);

    expect(await store.loadPairing()).toEqual(pairingB);
    expect(store.getPairingRevision()).toBe(revision);
    expect(store.getPairingSnapshot()).toMatchObject({ paired: true, reason: null });
  });

  it('keeps pairing B when its save is queued ahead of a Disconnect clear for A', async () => {
    const store = await freshStore();
    await store.savePairing(info);
    const generation = store.getCredentialGeneration();

    const saving = store.savePairing(pairingB);
    const clearing = store.clearPairing('disconnected', generation);
    await Promise.all([saving, clearing]);

    expect(await store.loadPairing()).toEqual(pairingB);
  });

  it('checks the credential again when a re-pair starts while the clear waits its turn', async () => {
    const store = await freshStore();
    await store.savePairing(info);
    const generation = store.getCredentialGeneration();
    const seen: (boolean | null)[] = [];
    store.subscribePairing(() => seen.push(store.getPairingSnapshot().paired));

    const clearing = store.clearPairing('disconnected', generation);
    const saving = store.savePairing(pairingB);
    await Promise.all([clearing, saving]);

    expect(seen).toEqual([true]);
    expect(await store.loadPairing()).toEqual(pairingB);
  });
});

// v0.37.1 round 12 (review of round 11, finding 2): an update of the stored pairing's address,
// Vault id or desktop name read the pairing, waited, then wrote it back. A new pairing saved
// during that wait was overwritten with the previous pairing's token.
describe('v0_37 round 12: pairing metadata updates never restore a previous credential', () => {
  const pairingB = { ...info, token: 'tok-b', vaultId: 'vault-b', deviceId: 'dev-2' };

  type Store = typeof import('./pairing-store');
  type Secure = { getItemAsync: jest.Mock };

  /** A fresh store, and the SecureStore mock that copy of the module uses. */
  function storeWithSecure(): { store: Store; secure: Secure } {
    mockMemory.clear();
    let store: Store | undefined;
    let secure: Secure | undefined;
    jest.isolateModules(() => {
      secure = jest.requireMock<Secure>('expo-secure-store');
      store = jest.requireActual<Store>('./pairing-store');
    });
    return { store: store!, secure: secure! };
  }

  /** The next SecureStore read answers with what is stored now, but only when released. */
  function holdNextRead(secure: Secure): () => void {
    let release = () => {};
    secure.getItemAsync.mockImplementationOnce((k: string) => {
      const value = mockMemory.get(k) ?? null;
      return new Promise((resolve) => {
        release = () => resolve(value);
      });
    });
    return () => release();
  }

  it.each([
    ['address', (s: Store) => s.updateLanAddr('192.168.1.9', info.token)],
    ['Vault id', (s: Store) => s.updateVaultId('vault-a', 'vault-a2', info.token)],
    ['desktop name', (s: Store) => s.updateDesktopName('Laptop', info.token)],
  ])('an update of the %s that read pairing A before pairing B was saved leaves B stored', async (_what, update) => {
    const { store, secure } = storeWithSecure();
    await store.savePairing(info);
    const release = holdNextRead(secure);
    const updating = update(store);
    const saving = store.savePairing(pairingB);
    await new Promise((r) => setTimeout(r, 0));
    release();
    await updating;
    await saving;
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? 'null')?.token).toBe('tok-b');
    expect((await store.loadPairing())?.vaultId).toBe('vault-b');
  });

  it('an update started after pairing B was saved, for pairing A, writes nothing', async () => {
    const { store } = storeWithSecure();
    await store.savePairing(info);
    await store.savePairing(pairingB);
    await store.updateLanAddr('192.168.1.9', info.token);
    expect(await store.loadPairing()).toEqual(pairingB);
  });
});

describe('v0_37_1 the committed Vault decides which credential survives a pairing interruption', () => {
  const pairingB = { ...info, token: 'tok-b', vaultId: 'vault-b', deviceId: 'dev-2' };

  function loadStore() {
    return jest.requireActual<typeof import('./pairing-store')>('./pairing-store');
  }

  beforeEach(() => {
    jest.resetModules();
    mockMemory.clear();
    mockCommittedPairing = null;
  });

  it('leaves the old Vault and pairing alone if SecureStore cannot stage the new credential', async () => {
    const store = loadStore();
    const secure = jest.requireMock<{ setItemAsync: jest.Mock }>('expo-secure-store');
    const db = jest.requireMock<{ commitVaultPairing: jest.Mock }>('../db/vault-switch');
    await store.savePairing(info);
    db.commitVaultPairing.mockClear();
    const denied = new Error('SecureStore write failed');
    secure.setItemAsync.mockRejectedValueOnce(denied);

    await expect(store.savePairing(pairingB, false)).rejects.toBe(denied);
    expect(store.pairingSaveDefinitelyUncommitted(denied)).toBe(true);
    expect(db.commitVaultPairing).not.toHaveBeenCalled();
    expect(await store.loadPairing()).toEqual(info);
  });

  it('recovers the old credential on restart if SQLite did not commit the staged Vault', async () => {
    const store = loadStore();
    const db = jest.requireMock<{ commitVaultPairing: jest.Mock }>('../db/vault-switch');
    await store.savePairing(info);
    const rollback = new Error('SQLite rolled back the switch');
    db.commitVaultPairing.mockRejectedValueOnce(rollback);

    await expect(store.savePairing(pairingB, true)).rejects.toBe(rollback);
    expect(store.pairingSaveDefinitelyUncommitted(rollback)).toBe(true);
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '').vaultTransition.next).toEqual(pairingB);
    jest.resetModules();
    expect(await loadStore().loadPairing()).toEqual(info);
  });

  it('does not classify an unreadable commit outcome as safe to revoke', async () => {
    const store = loadStore();
    const db = jest.requireMock<{ commitVaultPairing: jest.Mock; pairingWasCommitted: jest.Mock }>('../db/vault-switch');
    await store.savePairing(info);
    db.commitVaultPairing.mockRejectedValueOnce(new Error('commit outcome unknown'));
    db.pairingWasCommitted.mockRejectedValueOnce(new Error('receipt unreadable'));
    const failure = await store.savePairing(pairingB).catch((error: unknown) => error);
    expect(store.pairingSaveDefinitelyUncommitted(failure)).toBe(false);
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '').vaultTransition.next).toEqual(pairingB);
  });

  it('recovers the new credential on restart if SQLite committed before compaction failed', async () => {
    const store = loadStore();
    const secure = jest.requireMock<{ setItemAsync: jest.Mock }>('expo-secure-store');
    await store.savePairing(info);
    secure.setItemAsync.mockImplementationOnce((key: string, value: string) => {
      mockMemory.set(key, value);
      return Promise.resolve();
    });
    secure.setItemAsync.mockRejectedValueOnce(new Error('could not compact the pairing'));

    await expect(store.savePairing(pairingB, true)).resolves.toBeUndefined();
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '').vaultTransition.next).toEqual(pairingB);
    jest.resetModules();
    expect(await loadStore().loadPairing()).toEqual(pairingB);
  });

  it('leaves a checkpoint-failed envelope in place until its receipt is durable', async () => {
    const store = loadStore();
    const db = jest.requireMock<{
      checkpointPairing: jest.Mock;
      commitVaultPairing: jest.Mock;
    }>('../db/vault-switch');
    await store.savePairing(info);
    const busy = new Error('checkpoint busy');
    db.commitVaultPairing.mockImplementationOnce(() => {
      mockCommittedPairing = pairingB.deviceId;
      return Promise.reject(busy);
    });

    await store.savePairing(pairingB);
    expect(await store.loadPairing()).toEqual(pairingB);
    db.checkpointPairing.mockRejectedValueOnce(busy);
    await expect(store.updateDesktopName('B name', pairingB.token)).rejects.toBe(busy);
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '').vaultTransition.previous).toEqual(info);

    // An OS interruption before the checkpoint can lose the SQLite commit.
    mockCommittedPairing = info.deviceId;
    jest.resetModules();
    expect(await loadStore().loadPairing()).toEqual(info);
  });

  it('does not guess a credential when a staged record meets an unrelated database receipt', async () => {
    const store = loadStore();
    const db = jest.requireMock<{ commitVaultPairing: jest.Mock }>('../db/vault-switch');
    await store.savePairing(info);
    db.commitVaultPairing.mockRejectedValueOnce(new Error('interrupted before SQLite committed'));
    await expect(store.savePairing(pairingB)).rejects.toThrow('interrupted');

    mockCommittedPairing = 'receipt-from-an-unrelated-backup';
    jest.resetModules();
    const restored = loadStore();
    await expect(restored.loadPairing()).resolves.toBeNull();
    expect(restored.getPairingSnapshot().paired).toBe(false);
  });

  it('keeps the first committed pairing when the next queued save rolls back', async () => {
    const store = loadStore();
    const db = jest.requireMock<{ commitVaultPairing: jest.Mock }>('../db/vault-switch');
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    db.commitVaultPairing.mockImplementationOnce(async (_vault, _keep, receipt: string) => {
      started.resolve();
      await release.promise;
      mockCommittedPairing = receipt;
    });
    db.commitVaultPairing.mockRejectedValueOnce(new Error('could not commit second pairing'));
    const snapshots: (boolean | null)[] = [];
    store.subscribePairing(() => snapshots.push(store.getPairingSnapshot().paired));
    const first = store.savePairing(info);
    const second = store.savePairing(pairingB).catch((e: unknown) => e);
    const reading = store.loadPairing();
    await started.promise;
    expect(snapshots).toEqual([]);
    release.resolve();

    await first;
    expect(await second).toEqual(new Error('could not commit second pairing'));
    expect(await reading).toEqual(info);
    expect(snapshots).toEqual([true]);
  });

  it('uses the Vault ID whose remint committed, even with the same device ID and token', async () => {
    const store = loadStore();
    const secure = jest.requireMock<{ setItemAsync: jest.Mock }>('expo-secure-store');
    const db = jest.requireMock<{ commitVaultIdChange: jest.Mock }>('../db/vault-switch');
    await store.savePairing(info);
    const rolledBack = new Error('remint rolled back');
    db.commitVaultIdChange.mockRejectedValueOnce(rolledBack);
    await expect(store.updateVaultId(info.vaultId, 'reminted', info.token)).rejects.toBe(rolledBack);
    expect(await store.loadPairing()).toEqual(info);

    secure.setItemAsync.mockImplementationOnce((key: string, value: string) => {
      mockMemory.set(key, value);
      return Promise.resolve();
    });
    secure.setItemAsync.mockRejectedValueOnce(new Error('could not compact the remint'));
    await store.updateVaultId(info.vaultId, 'reminted', info.token);
    expect(db.commitVaultIdChange).toHaveBeenLastCalledWith(info.vaultId, 'reminted', 'remint-receipt');
    jest.resetModules();
    expect(await loadStore().loadPairing()).toEqual({ ...info, vaultId: 'reminted' });
  });
});
