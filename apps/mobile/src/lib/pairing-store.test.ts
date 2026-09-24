// v0.30.2: the ordering the gray-screen fix rests on. SecureStore is the system boundary
// and the only thing mocked; the store's own logic runs for real.
// `mock`-prefixed: jest hoists the factory above this line and only lets it reach
// variables named that way.
const mockMemory = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(mockMemory.get(k) ?? null)),
  setItemAsync: jest.fn((k: string, v: string) => Promise.resolve(void mockMemory.set(k, v))),
  deleteItemAsync: jest.fn((k: string) => Promise.resolve(void mockMemory.delete(k))),
}));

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
    await store.clearPairing('disconnected');
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'disconnected' });
    expect(mockMemory.size).toBe(0);
  });
});
