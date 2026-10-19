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
import { File } from 'expo-file-system';
import endpointFixture from '../../../../packages/shared/src/fixtures/iroh-endpoint.json';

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
  nextId: 1000,
  calls: [] as NativeCall[],
  cancelled: [] as number[],
  /** The test's answer for each `request`; the default is a 200 `/health`. */
  answer: (_call: NativeCall): Promise<{ status: number; headers: [string, string][]; body: string }> =>
    Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' }),
  downloadAnswer: (_call: NativeCall): Promise<{ status: number; headers: [string, string][]; body: string }> =>
    Promise.resolve({ status: 200, headers: [], body: '' }),
  uploadAnswer: (_call: NativeCall): Promise<{ status: number; headers: [string, string][]; body: string }> =>
    Promise.resolve({ status: 200, headers: [], body: JSON.stringify({ filePath: 'a/b.jpg' }) }),
  /** Pending requests, so `cancel` can reject them as the native side would. */
  pending: new Map<number, (e: Error) => void>(),
};
jest.mock('@modules/iroh-transport', () => ({
  IROH_ERRORS: { cancelled: 'ERR_IROH_CANCELLED', wrongKey: 'ERR_IROH_WRONG_KEY', notPaired: 'ERR_IROH_NOT_PAIRED' },
  isIrohAvailable: () => mockNative.available,
  iroh: {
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
      mockNative.calls.push({ ...call, peer: { ...call.peer, addrs: [...call.peer.addrs] } });
      return mockNative.answer(call).then((a) => ({
        ...a,
        bytes: a.body.length,
        elapsedMs: 1,
        route: { kind: 'direct', addr: '192.168.1.9:51234', rttMs: 1 },
      }));
    },
    downloadToFile: (call: NativeCall) => {
      mockNative.calls.push({ ...call, peer: { ...call.peer, addrs: [...call.peer.addrs] } });
      return mockNative.downloadAnswer(call).then((answer) => ({
        ...answer, bytes: answer.body.length, elapsedMs: 1,
        route: { kind: 'direct', addr: '192.168.1.9:51234', rttMs: 1 },
      }));
    },
    uploadFromFile: (call: NativeCall) => {
      mockNative.calls.push({ ...call, peer: { ...call.peer, addrs: [...call.peer.addrs] } });
      return mockNative.uploadAnswer(call).then((answer) => ({
        ...answer, bytes: answer.body.length, elapsedMs: 1,
        route: { kind: 'direct', addr: '192.168.1.9:51234', rttMs: 1 },
      }));
    },
    probeWrongKey: () => Promise.resolve('A3 inconclusive: test'),
  },
}));

type Client = typeof import('./client');
type Store = typeof import('../lib/pairing-store');

const ID_A = endpointFixture.endpointId;
const ID_B = 'b'.repeat(64);
function pairing(over: Record<string, unknown> = {}) {
  return { desktopEndpointId: ID_A, relayUrl: null, addrs: ['192.168.1.9:7414'],
    vaultId: 'vault-a', token: 'token-a', deviceId: 'dev-a', desktopName: null, ...over };
}
const fetchMock = jest.fn();

function load(): { client: Client; store: Store } {
  mockSecure.clear();
  mockSecure.set('tesseract.irohSecret', 'obsolete');
  mockNative.available = true;
  mockNative.calls = [];
  mockNative.cancelled = [];
  mockNative.pending.clear();
  mockNative.answer = () => Promise.resolve({ status: 200,
    headers: [['content-type', 'application/json']], body: '{}' });
  mockNative.downloadAnswer = () => Promise.resolve({ status: 200, headers: [], body: '' });
  mockNative.uploadAnswer = () => Promise.resolve({ status: 200, headers: [],
    body: JSON.stringify({ filePath: 'a/b.jpg' }) });
  mockMode.pending = false;
  mockMode.learned = [];
  mockMode.sent = [];
  mockFollowVaultIdChange.mockClear();
  fetchMock.mockReset();
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  let out: { client: Client; store: Store } | undefined;
  jest.isolateModules(() => {
    out = { client: jest.requireActual<Client>('./client'),
      store: jest.requireActual<Store>('../lib/pairing-store') };
  });
  return out!;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const callsTo = (path: string) => mockNative.calls.filter((call) => call.path === path);

describe('v0_32 iroh-only phone client', () => {
  it('v0_32 sends the health probe and request to the pinned desktop key and clears the old JS secret', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    expect(callsTo('/health')).toHaveLength(2);
    expect(mockNative.calls.every((call) => call.peer.id === ID_A)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockSecure.has('tesseract.irohSecret')).toBe(false);
  });

  it('v0_32 updates health hints for subsequent requests without changing the desktop key', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = () => Promise.resolve({ status: 200,
      headers: [['content-type', 'application/json']],
      body: JSON.stringify({ irohAddrs: ['10.0.0.9:4444'], relayUrl: 'https://relay.example/' }) });
    await client.api.health();
    expect(JSON.parse(mockSecure.get('tesseract.pairing') ?? '{}')).toMatchObject({
      desktopEndpointId: ID_A, addrs: ['10.0.0.9:4444'], relayUrl: 'https://relay.example/' });
    expect(callsTo('/health')[0]?.peer.addrs).toEqual(['192.168.1.9:7414']);
    expect(callsTo('/health').at(-1)?.peer).toMatchObject({
      id: ID_A, addrs: ['10.0.0.9:4444'], relayUrl: 'https://relay.example/' });
  });

  it('v0_32 refreshes hints from a direct authenticated health call on a cached route', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    mockNative.answer = () => Promise.resolve({ status: 200,
      headers: [['content-type', 'application/json']],
      body: JSON.stringify({ irohAddrs: ['10.0.0.8:5555'], relayUrl: null }) });
    await client.api.health();
    await client.api.listCollections();
    expect(callsTo('/collections')[0]?.peer).toMatchObject({
      id: ID_A, addrs: ['10.0.0.8:5555'] });
  });

  it('v0_32 handles the wrong desktop key separately from unreachable', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = () => Promise.reject(Object.assign(new Error('invalid peer certificate'),
      { code: 'ERR_IROH_WRONG_KEY' }));
    await expect(client.api.health()).rejects.toBeInstanceOf(client.WrongDesktopKeyError);
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  it('v0_32 treats handshake not paired as a revoked Device', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = () => Promise.reject(Object.assign(new Error('not paired'),
      { code: 'ERR_IROH_NOT_PAIRED' }));
    await expect(client.api.health()).rejects.toBeInstanceOf(client.UnauthorizedError);
    await flush();
    expect(store.getPairingSnapshot()).toMatchObject({ paired: false, reason: 'revoked' });
  });

  it('v0_32 keeps the pairing when another Vault answers its authenticated health probe', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = () => Promise.resolve({ status: 401,
      headers: [['x-tesseract-vault-id', 'vault-b']], body: '' });
    await expect(client.api.health()).rejects.toBeInstanceOf(client.AnotherVaultError);
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  it('v0_32 holds an unreachable verdict without clearing the pairing', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = () => Promise.reject(Object.assign(new Error('offline'),
      { code: 'ERR_IROH_HANDSHAKE' }));
    await expect(client.api.health()).rejects.toThrow(/reach your desktop/);
    await expect(client.api.health()).rejects.toThrow(/reach your desktop/);
    expect(callsTo('/health')).toHaveLength(1);
    expect(store.getPairingSnapshot().paired).toBe(true);
  });

  it('v0_32 sends a request once more after x-tesseract-restarted', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    let count = 0;
    mockNative.answer = (call) => Promise.resolve(call.path === '/collections' && count++ === 0
      ? { status: 503, headers: [['x-tesseract-restarted', '1']], body: '' }
      : { status: 200, headers: [['content-type', 'application/json']], body: '[]' });
    await expect(client.api.listCollections()).resolves.toEqual([]);
    expect(callsTo('/collections')).toHaveLength(2);
  });

  it('v0_32 drops a late old pairing health reply after a re-pair', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    let finishOld: (() => void) | undefined;
    mockNative.answer = (call) => call.headers.Authorization === 'Bearer token-a'
      ? new Promise((resolve) => { finishOld = () => resolve({ status: 200,
          headers: [['content-type', 'application/json']],
          body: JSON.stringify({ irohAddrs: ['old:7414'], relayUrl: null }) }); })
      : Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '{}' });
    const old = client.api.health();
    await flush();
    await store.savePairing(pairing({ desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b' }));
    finishOld!();
    await expect(old).rejects.toThrow(/pairing changed/);
    expect(JSON.parse(mockSecure.get('tesseract.pairing') ?? '{}').desktopEndpointId).toBe(ID_B);
  });

  it('v0_32 a late old download refusal does not clear the new pairing', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    let refuseOld: ((error: Error) => void) | undefined;
    mockNative.downloadAnswer = () => new Promise((_resolve, reject) => { refuseOld = reject; });
    const old = client.api.downloadAttachment('attachment-a', new File('file:///tmp/attachment-a'));
    await flush();
    expect(refuseOld).toBeDefined();
    await store.savePairing(pairing({ desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b' }));
    refuseOld!(Object.assign(new Error('not paired'), { code: 'ERR_IROH_NOT_PAIRED' }));
    // Review r9 (L2): not D11's "no longer paired", which would end a run under the new pairing.
    await expect(old).rejects.toBeInstanceOf(client.PairingChangedError);
    await flush();
    expect(store.getPairingSnapshot().paired).toBe(true);
    expect(JSON.parse(mockSecure.get('tesseract.pairing') ?? '{}')).toMatchObject({
      desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b',
    });
  });

  // Review r9 (L2): a sync run's push still out across Disconnect and a new pairing. Its
  // 401 refuses the old token; the run must not end on "no longer paired" for a phone
  // that has just paired, so the step gets an error it catches and goes on from.
  it('v0_32 a late old 401 after a re-pair is not D11 no longer paired', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    let refuseOld: (() => void) | undefined;
    mockNative.answer = (call) => call.headers.Authorization === 'Bearer token-a'
      ? new Promise((resolve) => { refuseOld = () => resolve({ status: 401,
          headers: [['x-tesseract-vault-id', 'vault-a']], body: '' }); })
      : Promise.resolve({ status: 200, headers: [['content-type', 'application/json']], body: '[]' });
    const old = client.api.listTags();
    await flush();
    expect(refuseOld).toBeDefined();
    await store.savePairing(pairing({ desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b' }));
    refuseOld!();
    const error = await old.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(client.PairingChangedError);
    expect(error).not.toBeInstanceOf(client.UnauthorizedError);
    await flush();
    expect(store.getPairingSnapshot().paired).toBe(true);
    // The new pairing's requests go on as normal.
    await expect(client.api.listTags()).resolves.toEqual([]);
  });

  // Review r10 (L1): every D11 class, not only the same-Vault 401 that goes through
  // `unpaired`. A request, upload or download still out under the old token across a
  // Disconnect and a new pair, answered with the old desktop's wrong key or another
  // Vault's 401, must end as `PairingChangedError`: a run joined by the new pairing's
  // trigger would otherwise end at that sentence and store it as Last error. The new
  // pairing's route, already found, stays cached (no new `/health` walk).
  type Late = { settle: (error: Error | null, answer?: { status: number; headers: [string, string][]; body: string }) => void };
  const wrongKey = () => Object.assign(new Error('invalid peer certificate'), { code: 'ERR_IROH_WRONG_KEY' });
  const otherVault401 = { status: 401, headers: [['x-tesseract-vault-id', 'vault-b']] as [string, string][], body: '' };
  it.each([
    ['request wrong key', 'request', wrongKey, null],
    ['request 401 from another Vault', 'request', null, otherVault401],
    ['upload wrong key', 'upload', wrongKey, null],
    ['upload 401 from another Vault', 'upload', null, otherVault401],
    ['download wrong key', 'download', wrongKey, null],
    ['download 401', 'download', null, { status: 401, headers: [] as [string, string][], body: '' }],
  ] as const)('v0_32 a late old %s after a re-pair is not D11', async (_name, kind, error, answer) => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    const late: Late = { settle: () => {} };
    const held = (call: NativeCall) => call.headers.Authorization === 'Bearer token-a'
      ? new Promise<{ status: number; headers: [string, string][]; body: string }>((resolve, reject) => {
          late.settle = (e, a) => (e ? reject(e) : resolve(a!));
        })
      : null;
    const ok = { status: 200, headers: [['content-type', 'application/json']] as [string, string][], body: '[]' };
    mockNative.answer = (call) => held(call) ?? Promise.resolve(ok);
    mockNative.uploadAnswer = (call) => held(call) ?? Promise.resolve({ status: 200, headers: [], body: '{}' });
    mockNative.downloadAnswer = (call) => held(call) ?? Promise.resolve({ status: 200, headers: [], body: '' });
    const old = kind === 'request'
      ? client.api.listTags()
      : kind === 'upload'
        ? client.api.putAttachment('attachment-a', 'object-a', 'file:///tmp/attachment-a', 'image/jpeg')
        : client.api.downloadAttachment('attachment-a', new File('file:///tmp/attachment-a'));
    await flush();
    await store.savePairing(pairing({ desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b' }));
    // The new pairing finds its desktop before the old answer lands.
    await expect(client.api.listTags()).resolves.toEqual([]);
    const walks = callsTo('/health').length;
    late.settle(error ? error() : null, answer ?? undefined);
    const thrown = await old.then(() => null, (e: unknown) => e);
    expect(thrown).toBeInstanceOf(client.PairingChangedError);
    for (const d11 of [client.WrongDesktopKeyError, client.AnotherVaultError, client.UnauthorizedError]) {
      expect(thrown).not.toBeInstanceOf(d11);
    }
    await flush();
    expect(store.getPairingSnapshot().paired).toBe(true);
    await expect(client.api.listTags()).resolves.toEqual([]);
    expect(callsTo('/health')).toHaveLength(walks);
    expect(mockNative.calls.at(-1)?.headers.Authorization).toBe('Bearer token-b');
  });

  it('v0_32 an abort cancels the native call by the id Rust handed out', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    mockNative.answer = (call) => call.path === '/devices/me/commands'
      ? new Promise((_resolve, reject) => mockNative.pending.set(call.requestId, reject))
      : Promise.resolve({ status: 200, headers: [], body: '' });
    const controller = new AbortController();
    const poll = client.api.pollCommands(controller.signal);
    await flush();
    const [call] = callsTo('/devices/me/commands');
    expect(call).toBeDefined();
    controller.abort();
    await expect(poll).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNative.cancelled).toEqual([call!.requestId]);
  });

  it('v0_32 an abort during the hand-over still cancels that call', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    const controller = new AbortController();
    mockNative.answer = (call) => {
      if (call.path !== '/devices/me/commands') return Promise.resolve({ status: 200, headers: [], body: '' });
      controller.abort();
      return new Promise(() => {});
    };
    await expect(client.api.pollCommands(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNative.cancelled).toEqual([callsTo('/devices/me/commands')[0]!.requestId]);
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

  it('v0_32 a missing native transport sends nothing', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.available = false;
    await expect(client.api.health()).rejects.toThrow();
    expect(mockNative.calls).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('v0_32 a restart refusal is sent once more over iroh, never twice', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    mockNative.answer = (call) => Promise.resolve(call.path === '/collections'
      ? { status: 503, headers: [['x-tesseract-restarted', '1']], body: '' }
      : { status: 200, headers: [['content-type', 'application/json']], body: '{}' });
    await expect(client.api.listCollections()).rejects.toThrow(/API error 503/);
    expect(callsTo('/collections')).toHaveLength(2);
  });

  it('v0_32 the first request after a re-pair goes to the new desktop with the new token', async () => {
    const { client, store } = load();
    await store.savePairing(pairing());
    await client.api.health();
    await store.clearPairing('disconnected');
    await store.savePairing(pairing({ desktopEndpointId: ID_B, token: 'token-b', deviceId: 'dev-b' }));
    mockNative.calls = [];
    await client.api.health();
    expect(mockNative.calls.length).toBeGreaterThan(0);
    for (const call of mockNative.calls) {
      expect(call.peer.id).toBe(ID_B);
      expect(call.headers.Authorization).toBe('Bearer token-b');
    }
  });
});
