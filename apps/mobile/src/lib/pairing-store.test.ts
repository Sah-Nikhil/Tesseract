import endpointFixture from '../../../../packages/shared/src/fixtures/iroh-endpoint.json';
const mockMemory = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((key: string) => Promise.resolve(mockMemory.get(key) ?? null)),
  setItemAsync: jest.fn((key: string, value: string) => Promise.resolve(void mockMemory.set(key, value))),
  deleteItemAsync: jest.fn((key: string) => Promise.resolve(void mockMemory.delete(key))),
}));

const ID_A = endpointFixture.endpointId;
const ID_B = 'b'.repeat(64);
const info = { desktopEndpointId: ID_A, relayUrl: null, addrs: ['192.168.1.9:7414'],
  vaultId: 'vault-a', token: 'tok', deviceId: 'dev-1', desktopName: null };

function freshStore(): typeof import('./pairing-store') {
  mockMemory.clear();
  const secure = jest.requireMock('expo-secure-store') as { setItemAsync: jest.Mock };
  secure.setItemAsync.mockClear();
  let store: typeof import('./pairing-store') | undefined;
  jest.isolateModules(() => { store = jest.requireActual<typeof import('./pairing-store')>('./pairing-store'); });
  return store!;
}

describe('v0_32 pairing store', () => {
  it('v0_32 publishes a pair and a disconnect synchronously', async () => {
    const store = freshStore();
    await store.loadPairing();
    await store.savePairing(info);
    expect(store.getPairingSnapshot().paired).toBe(true);
    await store.clearPairing('disconnected');
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'disconnected' });
  });

  it('v0_32 routes a v1 stored blob to the upgraded explanation', async () => {
    const store = freshStore();
    mockMemory.set('tesseract.pairing', JSON.stringify({ ...info, desktopEndpointId: undefined,
      tsAddr: '100.64.0.1', port: 7414 }));
    expect(await store.loadPairing()).toBeNull();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'upgraded' });
  });

  it('v0_32 rewrites new address hints once and never changes the desktop key', async () => {
    const store = freshStore();
    await store.savePairing(info);
    const generation = store.getPairingIdentityRevision();
    const secure = jest.requireMock('expo-secure-store') as { setItemAsync: jest.Mock };
    secure.setItemAsync.mockClear();
    await store.updateAddressHints(['10.0.0.9:4444'], 'https://relay.example/', generation);
    expect(secure.setItemAsync).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '{}')).toMatchObject({
      desktopEndpointId: ID_A, addrs: ['10.0.0.9:4444'], relayUrl: 'https://relay.example/' });
    await store.updateAddressHints(['10.0.0.9:4444'], 'https://relay.example/', generation);
    expect(secure.setItemAsync).toHaveBeenCalledTimes(1);
    expect(store.getPairingIdentityRevision()).toBe(generation);
  });

  it('v0_32 drops a pre-re-pair health reply without writing any hints', async () => {
    const store = freshStore();
    await store.savePairing(info);
    const oldGeneration = store.getPairingIdentityRevision();
    await store.savePairing({ ...info, desktopEndpointId: ID_B, token: 'tok-b', deviceId: 'dev-b' });
    const secure = jest.requireMock('expo-secure-store') as { setItemAsync: jest.Mock };
    secure.setItemAsync.mockClear();
    await store.updateAddressHints(['old-desktop:7414'], 'https://old.example/', oldGeneration);
    expect(secure.setItemAsync).not.toHaveBeenCalled();
    expect(JSON.parse(mockMemory.get('tesseract.pairing') ?? '{}').desktopEndpointId).toBe(ID_B);
  });
  it('is paired the moment savePairing resolves, with no second read', async () => {
    const store = freshStore();
    await store.loadPairing();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: false, reason: null });
    await store.savePairing(info);
    expect(store.getPairingSnapshot().paired).toBe(true);
  });
  it('listeners observe the new state, not the old one', async () => {
    const store = freshStore();
    await store.loadPairing();
    const seen: (boolean | null)[] = [];
    store.subscribePairing(() => seen.push(store.getPairingSnapshot().paired));
    await store.savePairing(info);
    await store.clearPairing();
    expect(seen).toEqual([true, false]);
  });
  it('an unreadable keystore resolves as not paired instead of spinning forever', () => {
    const store = freshStore();
    store.markPairingUnreadable();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: false, reason: null });
  });
  it('a clear after a pair reads as revoked, so the screen can say why', async () => {
    const store = freshStore();
    await store.savePairing(info);
    await store.clearPairing();
    expect(store.getPairingSnapshot()).toEqual({ paired: false, wasPaired: true, reason: 'revoked' });
  });
});
