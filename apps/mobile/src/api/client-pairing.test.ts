// v0.37.1 round 11 (review of round 10, finding 2): a late answer about a previous pairing never
// becomes the route in use.
//
// The walk installed whatever route its probe found (`found`) and only then asked whether that
// route was the one in use, so a `/health` answer from Vault A that arrived after the phone had
// re-paired with Vault B cached A's address and token again, adopted A's settings and sent the
// next `GET /tags` to A. Route installation, the probe's side effects (the stored Vault id and
// desktop name, the LAN address, an unpairing) and every settings send are now bound to the
// pairing they were started under. The production client, with fetch and the native modules
// replaced.

import { SYNC_PROTOCOL } from '@tesseract/shared';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(mockSecure.get(k) ?? null)),
  setItemAsync: jest.fn((k: string, v: string) => {
    mockSecure.set(k, v);
    return Promise.resolve();
  }),
  deleteItemAsync: jest.fn((k: string) => {
    mockSecure.delete(k);
    return Promise.resolve();
  }),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(() => Promise.resolve(null)),
    setItem: jest.fn(() => Promise.resolve()),
    removeItem: jest.fn(() => Promise.resolve()),
  },
}));
jest.mock('react-native-zeroconf', () => ({
  __esModule: true,
  default: class {
    on() {}
    removeListener() {}
    scan() {}
    stop() {}
  },
}));
jest.mock('expo-file-system', () => ({ File: class {}, UploadType: {}, Paths: {}, Directory: class {} }));
jest.mock('@modules/share-intent', () => ({ shareLog: jest.fn() }), { virtual: true });
jest.mock('../db/vault-switch', () => ({
  checkpointPairing: jest.fn(() => Promise.resolve()),
  getDataVaultId: jest.fn(() => Promise.resolve(null)),
  getVaultSettingScope: jest.fn((vaultId: string) => Promise.resolve(vaultId)),
  getPairingReceipt: jest.fn(() => Promise.resolve(null)),
  commitVaultIdChange: jest.fn(() => Promise.resolve()),
  commitVaultPairing: jest.fn(() => Promise.resolve()),
  pairingWasCommitted: jest.fn(() => Promise.resolve(false)),
}));

type Deferred = { resolve: (r: Response) => void };

interface Sent {
  url: string;
  token: string | null;
  method: string;
}

function health(vaultId: string, desktopName: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ ok: true, vaultId, desktopName, syncProtocol: SYNC_PROTOCOL, ...extra }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const PAIRING_A = {
  tsAddr: '10.0.0.1',
  lanAddr: null,
  port: 7414,
  vaultId: 'vault-a',
  token: 'token-a',
  deviceId: 'device-a',
  desktopName: 'Desktop A',
};
const PAIRING_B = {
  tsAddr: '10.0.0.2',
  lanAddr: null,
  port: 7414,
  vaultId: 'vault-b',
  token: 'token-b',
  deviceId: 'device-b',
  desktopName: 'Desktop B',
};

function setup() {
  jest.resetModules();
  mockSecure.clear();
  const sent: Sent[] = [];
  const held: Deferred[] = [];
  const firstProbe = Promise.withResolvers<void>();
  // Fresh module state per test (the route cache, the walk); `require`, as jest runs CommonJS.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = require('../lib/pairing-store') as typeof import('../lib/pairing-store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const client = require('./client') as typeof import('./client');
  const fetchMock = jest.fn((url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const token = headers.Authorization?.replace('Bearer ', '') ?? null;
    sent.push({ url, token, method: init?.method ?? 'GET' });
    if (url.endsWith('/health') && token === 'token-a') {
      // Vault A's probe is slow: it answers when the test says so.
      const answer = Promise.withResolvers<Response>();
      held.push({ resolve: answer.resolve });
      firstProbe.resolve();
      return answer.promise;
    }
    if (url.endsWith('/health') && token === 'token-b') return Promise.resolve(health('vault-b', 'Desktop B'));
    if (url.endsWith('/tags')) {
      return Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return Promise.resolve(new Response('', { status: 404 }));
  });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  return { sent, held, store, client, firstProbe: firstProbe.promise };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

describe('v0.37.1 round 11: a late answer about a previous pairing changes nothing (review finding 2)', () => {
  test('v0_37_1 a late Vault A health answer after re-pairing with B never sends with A or rewrites B', async () => {
    const { sent, held, store, client, firstProbe } = setup();
    await store.savePairing(PAIRING_A);
    // A request under pairing A starts a walk; A's probe is still out.
    const underA = client.api.listTags().catch((e: unknown) => e);
    await firstProbe;
    expect(held).toHaveLength(1);

    // The user re-pairs with B; B is found and synced with.
    await store.savePairing(PAIRING_B);
    await expect(client.api.listTags()).resolves.toEqual([]);

    // A's answer arrives late.
    held[0]!.resolve(health('vault-a-renamed', 'Desktop A renamed', { transcriptionMode: 'desktop' }));
    const outcome = await underA;
    expect(outcome).toBeInstanceOf(Error);
    await flush();
    // Nothing but A's own probe ever went out with A's token, and A's settings were not taken.
    expect(sent.filter((s) => s.token === 'token-a').map((s) => s.url)).toEqual(['http://10.0.0.1:7414/health']);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { transcriptionModeStore } = require('../lib/transcription-mode-store') as typeof import('../lib/transcription-mode-store');
    expect(transcriptionModeStore.get().mode).not.toBe('desktop');

    // The next request still goes to B with B's token; nothing was ever sent with A's token
    // after the re-pair except A's own probe.
    sent.length = 0;
    await expect(client.api.listTags()).resolves.toEqual([]);
    expect(sent.every((s) => s.token === 'token-b')).toBe(true);
    expect(sent.some((s) => s.url.startsWith('http://10.0.0.2:7414/tags'))).toBe(true);

    // B's stored pairing kept its own Vault id and name.
    const now = await store.loadPairing();
    expect(now).toMatchObject({ vaultId: 'vault-b', token: 'token-b', desktopName: 'Desktop B' });
  }, 30000); // The first setup loads the client and its dependencies, which can be slow under suite load.

  test('v0_37_1 a 401 from the previous pairing never unpairs the new one', async () => {
    const { held, store, client, firstProbe } = setup();
    await store.savePairing(PAIRING_A);
    const underA = client.api.listTags().catch((e: unknown) => e);
    await firstProbe;
    await store.savePairing(PAIRING_B);
    held[0]!.resolve(new Response('', { status: 401 }));
    await underA;
    await flush();
    expect(await store.loadPairing()).toMatchObject({ token: 'token-b' });
  });

  test('v0_37_1 a route cached for A is not used once the phone is paired with B', async () => {
    const { sent, held, store, client, firstProbe } = setup();
    await store.savePairing(PAIRING_A);
    const first = client.api.listTags();
    await firstProbe;
    held[0]!.resolve(health('vault-a', 'Desktop A'));
    await expect(first).resolves.toEqual([]);
    await store.savePairing(PAIRING_B);
    sent.length = 0;
    await expect(client.api.listTags()).resolves.toEqual([]);
    expect(sent.every((s) => s.token === 'token-b')).toBe(true);
  });
});
