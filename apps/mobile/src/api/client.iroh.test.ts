// v0.32 Stage A (ADR-0055): `api/client.ts` and `api/iroh-fetch.ts` over a mocked iroh
// transport. The 2026-10-17 review found two blockers that the pure tests in
// `lib/iroh-route.test.ts` could not see: an iroh pairing falling through to TCP when the
// native half is missing, and a re-pair reusing the previous pairing's route and token.
// Those need the real route cache, walk and request code, so this file runs them for
// real and mocks only the system boundary: the native modules, SecureStore, `fetch` and
// the database helper. It proves nothing about the Rust side or a real phone; gates
// A2–A10 stay with the device runs.

// `mock`-prefixed: jest hoists the factories above this line and lets them reach only
// variables named that way.
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(mockSecure.get(k) ?? null)),
  setItemAsync: jest.fn((k: string, v: string) => Promise.resolve(void mockSecure.set(k, v))),
  deleteItemAsync: jest.fn((k: string) => Promise.resolve(void mockSecure.delete(k))),
}));

jest.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    exists = true;
    size = 3;
    constructor(uri: string) {
      this.uri = uri;
    }
  },
  UploadType: { BINARY_CONTENT: 0 },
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

jest.mock('@modules/share-intent', () => ({ shareLog: jest.fn() }));
const mockFollowVaultIdChange = jest.fn((_from: string, _to: string) => Promise.resolve());
jest.mock('@/db/vault-switch', () => ({
  followVaultIdChange: (from: string, to: string) => mockFollowVaultIdChange(from, to),
}));
/** The transcription-mode store: `learn` and `sent` are recorded; `pending` asks for a send. */
const mockMode = { pending: false, learned: [] as unknown[], sent: [] as unknown[] };
jest.mock('@/lib/transcription-mode-store', () => ({
  transcriptionModeStore: {
    epoch: () => 0,
    learn: (mode: unknown) => {
      mockMode.learned.push(mode);
      return Promise.resolve(mockMode.pending ? 'send' : null);
    },
    get: () => ({ mode: 'phone', pending: mockMode.pending, changedAt: 0 }),
    sent: (mode: unknown) => {
      mockMode.sent.push(mode);
      mockMode.pending = false;
    },
  },
}));

/** What the native side would answer: `{ status, headers, body }`, or a pending promise. */
type NativeCall = {
  requestId: number;
  peer: { id: string; addrs: string[] };
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string | null;
};
const mockNative = {
  /** `isAvailable()`: true for the real module, false for the stub. */
  available: true,
  /** `EXPO_PUBLIC_IROH_PROTO === '1'` in the bundle. */
  buildSwitch: true,
  nextId: 1000,
  calls: [] as NativeCall[],
  cancelled: [] as number[],
  /** The test's answer for each `request`; the default is a 200 `/health`. */
  answer: (_call: NativeCall): Promise<{ status: number; headers: [string, string][]; body: string }> =>
    Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' }),
  /** Pending requests, so `cancel` can reject them as the native side would. */
  pending: new Map<number, (e: Error) => void>(),
};
jest.mock('@modules/iroh-transport', () => ({
  IROH_ERRORS: { cancelled: 'ERR_IROH_CANCELLED' },
  isIrohAvailable: () => mockNative.available,
  iroh: {
    generateSecretKey: () => Promise.resolve('ab'.repeat(32)),
    start: () => Promise.resolve({ nodeId: 'phone', bindMs: 1, loadMs: 1, alreadyRunning: false }),
    newRequestId: () => mockNative.nextId++,
    cancel: (id: number) => {
      mockNative.cancelled.push(id);
      const reject = mockNative.pending.get(id);
      if (!reject) return false;
      mockNative.pending.delete(id);
      reject(Object.assign(new Error('cancelled'), { code: 'ERR_IROH_CANCELLED' }));
      return true;
    },
    request: (call: NativeCall) => {
      mockNative.calls.push(call);
      return mockNative.answer(call).then((a) => ({
        ...a,
        bytes: a.body.length,
        elapsedMs: 1,
        route: { kind: 'direct', addr: '192.168.1.9:51234', rttMs: 1 },
      }));
    },
    probeWrongKey: () => Promise.resolve('A3 inconclusive: test'),
  },
}));

jest.mock('@/lib/iroh-route', () => ({
  ...jest.requireActual('@/lib/iroh-route'),
  get IROH_PROTO_BUILD() {
    return mockNative.buildSwitch;
  },
}));

type Client = typeof import('./client');
type Store = typeof import('../lib/pairing-store');
type Route = typeof import('../lib/iroh-route');

const ID_A = 'r5mn4yvyw2dnhnj3o2kbx3tvchn2gvd6mkeyhm3pfqxmftdcl3za';
const ID_B = 'b4xq7m2kz5c3vjn6hpw4rtd2ya7lsg3eofk6qnu5cm2xibvzrw3a';

function pairing(over: Record<string, unknown> = {}) {
  return {
    tsAddr: '100.64.0.1',
    lanAddr: '192.168.1.9',
    port: 7414,
    vaultId: 'vault-a',
    token: 'token-a',
    deviceId: 'dev-1',
    desktopName: null,
    irohId: ID_A,
    irohAddrs: ['192.168.1.9:51234'],
    ...over,
  };
}

const fetchMock = jest.fn();

/** A fresh copy of the client and the store it shares, with the phone's iroh key stored. */
function load(): { client: Client; store: Store; route: Route } {
  mockSecure.clear();
  mockSecure.set('tesseract.irohSecret', 'cd'.repeat(32));
  mockNative.available = true;
  mockNative.buildSwitch = true;
  mockNative.calls = [];
  mockNative.cancelled = [];
  mockNative.pending.clear();
  mockNative.answer = () =>
    Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' });
  mockMode.pending = false;
  mockMode.learned = [];
  mockMode.sent = [];
  mockFollowVaultIdChange.mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })),
  );
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  let out: { client: Client; store: Store; route: Route } | undefined;
  jest.isolateModules(() => {
    out = {
      client: jest.requireActual<Client>('./client'),
      store: jest.requireActual<Store>('../lib/pairing-store'),
      route: jest.requireActual<Route>('@/lib/iroh-route'),
    };
  });
  return out!;
}

/** Let `void clearPairing()` and friends settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));

const requestsTo = (path: string) => mockNative.calls.filter((c) => c.path === path);

describe('v0_32 client over iroh: which transport', () => {
  it('v0_32 an iroh pairing sends every request over iroh, never fetch', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    expect(fetchMock).not.toHaveBeenCalled();
    // The walk's probe, then the request itself, both to the paired key with its token.
    expect(mockNative.calls.map((c) => c.path)).toEqual(['/health', '/health']);
    for (const c of mockNative.calls) {
      expect(c.peer).toEqual({ id: ID_A, addrs: ['192.168.1.9:51234'] });
      expect(c.headers.Authorization).toBe('Bearer token-a');
    }
  });

  // Review finding 1: the bundle has the prototype on, the APK has the stub.
  it('v0_32 an iroh pairing with the native half missing sends nothing at all', async () => {
    const { client, store, route } = load();
    mockNative.available = false;
    await store.savePairing(pairing());
    await expect(client.api.health()).rejects.toBeInstanceOf(route.IrohUnavailableError);
    await expect(client.api.health()).rejects.toThrow(/nothing was sent/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockNative.calls).toHaveLength(0);
    // The pairing is kept: the build is wrong, not the credential.
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  it('v0_32 a non-iroh pairing keeps TCP in a prototype build', async () => {
    const { client, store } = load();
    mockNative.available = false;
    await store.savePairing(pairing({ irohId: undefined, irohAddrs: undefined }));
    await client.api.health();
    expect(mockNative.calls).toHaveLength(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://100.64.0.1:7414/health',
      'http://100.64.0.1:7414/health',
    ]);
  });

  it('v0_32 claims an iroh code over iroh, minting the key only then', async () => {
    const { client } = load();
    mockSecure.delete('tesseract.irohSecret');
    mockNative.answer = () =>
      Promise.resolve({
        status: 200,
        headers: [['content-type', 'application/json']],
        body: JSON.stringify({ token: 't', deviceId: 'd', vaultId: 'v' }),
      });
    const res = await client.pairWithDesktop(
      { addr: '100.64.0.1', port: 7414, iroh: { id: ID_A, addrs: [] } },
      { code: 'c', deviceName: 'phone', platform: 'android' },
    );
    expect(res.token).toBe('t');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(requestsTo('/pair')).toHaveLength(1);
    expect(mockSecure.get('tesseract.irohSecret')).toBe('ab'.repeat(32));
  });
});

describe('v0_32 client over iroh: answers', () => {
  it('v0_32 a 401 from another Vault keeps the pairing; our own Vault refusing ends it', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = (call) =>
      Promise.resolve(
        call.path === '/collections'
          ? { status: 401, headers: [['x-tesseract-vault-id', 'vault-b']], body: '' }
          : { status: 200, headers: [['content-type', 'application/json']], body: '{}' },
      );
    await expect(client.api.listCollections()).rejects.toThrow(/API error 401/);
    await flush();
    expect(store.getPairingSnapshot().paired).toBe(true);

    mockNative.answer = (call) =>
      Promise.resolve(
        call.path === '/collections'
          ? { status: 401, headers: [['x-tesseract-vault-id', 'vault-a']], body: '' }
          : { status: 200, headers: [['content-type', 'application/json']], body: '{}' },
      );
    await expect(client.api.listCollections()).rejects.toBeInstanceOf(client.UnauthorizedError);
    await flush();
    expect(store.getPairingSnapshot()).toMatchObject({ paired: false, reason: 'revoked' });
    expect(mockSecure.has('tesseract.pairing')).toBe(false);
  });

  it('v0_32 a restart refusal is sent once more over iroh, never twice', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    let refusals = 0;
    mockNative.answer = (call) => {
      if (call.path === '/collections' && refusals < 5) {
        refusals += 1;
        return Promise.resolve({ status: 503, headers: [['x-tesseract-restarted', '1']], body: '' });
      }
      return Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '[]' });
    };
    await expect(client.api.listCollections()).rejects.toThrow(/API error 503/);
    expect(requestsTo('/collections')).toHaveLength(2);

    refusals = 4; // one refusal left, then the desktop answers
    await expect(client.api.listCollections()).resolves.toEqual([]);
    expect(requestsTo('/collections')).toHaveLength(4);
  });

  it('v0_32 an abort cancels the native call by the id Rust handed out', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health(); // the route is found; the poll below goes straight out
    mockNative.answer = (call) =>
      call.path === '/devices/me/commands'
        ? new Promise((_resolve, reject) => mockNative.pending.set(call.requestId, reject))
        : Promise.resolve({ status: 200, headers: [], body: '' });
    const controller = new AbortController();
    const poll = client.api.pollCommands(controller.signal);
    await flush();
    const [call] = requestsTo('/devices/me/commands');
    expect(call).toBeDefined();
    controller.abort();
    await expect(poll).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNative.cancelled).toEqual([call!.requestId]);
  });

  // The JS half of review finding 3: an abort that lands while the call is being handed
  // to the native side still reaches `cancel` with that call's id. (The native half, a
  // cancel arriving before Rust registered the id, is the Rust test
  // `v0_32_cancel_before_registration_stops_the_request`.)
  it('v0_32 an abort during the hand-over still cancels that call', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    const controller = new AbortController();
    mockNative.answer = (call) => {
      if (call.path !== '/devices/me/commands') return Promise.resolve({ status: 200, headers: [], body: '' });
      controller.abort(); // before the native side has registered anything
      // Rust would refuse the call on arrival; this stand-in never answers at all, so
      // only the JS side's cancel and AbortError can end the poll.
      return new Promise(() => {});
    };
    await expect(client.api.pollCommands(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNative.cancelled).toEqual([requestsTo('/devices/me/commands')[0]!.requestId]);
  });

  it('v0_32 an already-aborted signal sends nothing', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    const before = mockNative.calls.length;
    const controller = new AbortController();
    controller.abort();
    await expect(client.api.pollCommands(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNative.calls).toHaveLength(before);
  });
});

describe('v0_32 client: a re-pair in the same process', () => {
  // Review finding 2: Disconnect, then pair with another desktop, then the first request.
  it('v0_32 the first request after a re-pair goes to the new desktop with the new token', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    expect(mockNative.calls.at(-1)?.peer.id).toBe(ID_A);

    await store.clearPairing('disconnected');
    await store.savePairing(pairing({ irohId: ID_B, irohAddrs: ['10.0.0.5:4433'], token: 'token-b', deviceId: 'dev-2' }));
    mockNative.calls = [];
    await client.api.health();
    expect(mockNative.calls.length).toBeGreaterThan(0);
    for (const c of mockNative.calls) {
      expect(c.peer).toEqual({ id: ID_B, addrs: ['10.0.0.5:4433'] });
      expect(c.headers.Authorization).toBe('Bearer token-b');
    }
  });

  it('v0_32 a re-pair over TCP to the same address sends the new token', async () => {
    const { client, store } = load();
    const tcp = { irohId: undefined, irohAddrs: undefined };
    await store.savePairing(pairing(tcp));
    await client.api.health();
    await store.clearPairing('disconnected');
    await store.savePairing(pairing({ ...tcp, token: 'token-b', deviceId: 'dev-2' }));
    fetchMock.mockClear();
    await client.api.health();
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer token-b');
    }
  });

  it("v0_32 a 401 earned by the old pairing's token does not clear the new pairing", async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    let refuseOld: (() => void) | undefined;
    mockNative.answer = (call) =>
      call.path === '/collections' && call.headers.Authorization === 'Bearer token-a'
        ? new Promise((resolve) => {
            refuseOld = () => resolve({ status: 401, headers: [], body: '' });
          })
        : Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' });
    const old = client.api.listCollections();
    await flush();

    await store.clearPairing('disconnected');
    await store.savePairing(pairing({ irohId: ID_B, token: 'token-b', deviceId: 'dev-2' }));
    refuseOld!();
    await expect(old).rejects.toBeInstanceOf(client.UnauthorizedError);
    await flush();
    expect(store.getPairingSnapshot().paired).toBe(true);
    expect(JSON.parse(mockSecure.get('tesseract.pairing') ?? '{}').token).toBe('token-b');
  });

  // Review r2, S1: the walk's `/health` for pairing A answers only after the phone was
  // disconnected and paired with B. Its body (a re-minted Vault id, a name, a mode that
  // asks for this phone's pending change) belongs to A and must not reach B, and nothing
  // may be sent to A's address with A's token.
  it("v0_32 a late /health of the old pairing leaves the new pairing alone", async () => {
    const { client, store } = load();
    mockMode.pending = true;
    await store.savePairing(pairing());
    let answerOld: (() => void) | undefined;
    mockNative.answer = (call) =>
      call.path === '/health' && call.headers.Authorization === 'Bearer token-a'
        ? new Promise((resolve) => {
            answerOld = () =>
              resolve({
                status: 200,
                headers: [['content-type', 'application/json']],
                body: JSON.stringify({ vaultId: 'vault-a-reminted', desktopName: 'Desk A', transcriptionMode: 'desktop' }),
              });
          })
        : Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' });
    const old = client.api.health();
    await flush();
    expect(answerOld).toBeDefined();

    await store.clearPairing('disconnected');
    const b = pairing({ irohId: ID_B, irohAddrs: ['10.0.0.5:4433'], token: 'token-b', deviceId: 'dev-2', vaultId: 'vault-b' });
    await store.savePairing(b);
    answerOld!();
    await expect(old).rejects.toThrow(/pairing changed/);
    await flush();
    await flush();

    expect(JSON.parse(mockSecure.get('tesseract.pairing') ?? '{}')).toEqual(b);
    expect(mockFollowVaultIdChange).not.toHaveBeenCalled();
    expect(mockMode.learned).toEqual([]);
    expect(mockMode.sent).toEqual([]);
    expect(requestsTo('/settings/transcription-mode')).toHaveLength(0);
    expect(mockNative.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  // Review finding 5: the key vanished while an iroh pairing exists.
  it('v0_32 a lost phone key ends the pairing as identity-reset instead of minting a new one', async () => {
    const { client, store, route } = load();
    mockSecure.delete('tesseract.irohSecret');
    await store.savePairing(pairing());
    await expect(client.api.health()).rejects.toBeInstanceOf(route.IrohIdentityLostError);
    await flush();
    expect(store.getPairingSnapshot()).toMatchObject({ paired: false, reason: 'identity-reset' });
    expect(mockSecure.has('tesseract.irohSecret')).toBe(false);
    expect(mockNative.calls).toHaveLength(0);
  });
});
