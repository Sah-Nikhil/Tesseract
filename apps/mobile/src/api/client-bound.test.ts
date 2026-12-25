// v0.37.1 round 12 (review of round 11, findings 2 and 6): an answer that arrives after a re-pair
// is never handed on, a sync run's requests never go out under a pairing made since, and a write
// never reaches a desktop that was rolled back to a build from before ADR-0059.
//
// The production client, with fetch and the native modules replaced (as in
// `client-pairing.test.ts`).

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
const mockUpload = jest.fn(() => Promise.resolve({ status: 200, body: '{}' }));
const mockDownload = jest.fn(() => Promise.resolve());
jest.mock('expo-file-system', () => ({
  File: class {
    static downloadFileAsync = mockDownload;
    exists = true;
    upload = mockUpload;
  },
  UploadType: {},
  Paths: {},
  Directory: class {},
}));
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

type Handler = (url: string, token: string | null, method: string) => Promise<Response> | undefined;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function setup(handler: Handler) {
  jest.resetModules();
  mockSecure.clear();
  mockUpload.mockClear();
  mockDownload.mockClear();
  const sent: Sent[] = [];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = require('../lib/pairing-store') as typeof import('../lib/pairing-store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const client = require('./client') as typeof import('./client');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const reach = require('../lib/reachability') as typeof import('../lib/reachability');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const compat = require('../lib/sync-compat') as typeof import('../lib/sync-compat');
  (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const token = headers.Authorization?.replace('Bearer ', '') ?? null;
    const method = init?.method ?? 'GET';
    sent.push({ url, token, method });
    const answer = handler(url, token, method);
    if (answer) return answer;
    if (url.endsWith('/health') && token === 'token-a') return Promise.resolve(health('vault-a', 'Desktop A'));
    if (url.endsWith('/health') && token === 'token-b') return Promise.resolve(health('vault-b', 'Desktop B'));
    return Promise.resolve(json([]));
  });
  return { sent, store, client, reach, compat };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

const OBJECT = { id: 'n1', type: 'note', title: 'A note', content: null } as never;
const REMAPPED_OBJECT = { id: 'remapped-note', type: 'note', title: 'Kept note', content: null } as never;

function holder() {
  const sent = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  return {
    sent: sent.promise,
    hold: () => {
      sent.resolve();
      return answer.promise;
    },
    release: answer.resolve,
  };
}

describe('v0.37.1 round 12: nothing of a previous pairing reaches the new one (review finding 2)', () => {
  test('v0_37_1 an object page that answers after a re-pair is refused, not handed to the pull', async () => {
    const page = holder();
    const { store, client, reach } = setup((url) => (url.includes('/objects?') ? page.hold() : undefined));
    await store.savePairing(PAIRING_A);
    const pull = client.api.listObjectsSince(0).catch((e: unknown) => e);
    await page.sent;
    await store.savePairing(PAIRING_B);
    page.release(json({ objects: [{ id: 'from-a' }], serverTime: 9876 }));
    expect(await pull).toBeInstanceOf(reach.PairingChangedError);
  });

  test('v0_37_1 a restart refusal answered after a re-pair is not sent again under the new pairing', async () => {
    const refusal = holder();
    const { sent, store, client, reach } = setup((url, token, method) =>
      url.endsWith('/objects') && method === 'POST' && token === 'token-a' ? refusal.hold() : undefined,
    );
    await store.savePairing(PAIRING_A);
    const push = client.api.pushObject(OBJECT).catch((e: unknown) => e);
    await refusal.sent;
    await store.savePairing(PAIRING_B);
    refusal.release(new Response('', { status: 503, headers: { 'x-tesseract-restarted': '1' } }));
    expect(await push).toBeInstanceOf(reach.PairingChangedError);
    await flush();
    expect(sent.filter((s) => s.method === 'POST' && s.token === 'token-b')).toEqual([]);
  });

  test('v0_37_1 requests bound to pairing A are never sent once the phone is paired with B', async () => {
    const { sent, store, client, reach } = setup(() => undefined);
    await store.savePairing(PAIRING_A);
    await expect(client.api.listTags()).resolves.toEqual([]);
    const underA = store.getCredentialGeneration();
    const run = client.apiForPairing(underA);
    await store.savePairing(PAIRING_B);
    sent.length = 0;
    await expect(run.pushObject(OBJECT)).rejects.toBeInstanceOf(reach.PairingChangedError);
    await expect(run.listTags()).rejects.toBeInstanceOf(reach.PairingChangedError);
    await expect(client.syncCompatibilityNow(underA)).rejects.toBeInstanceOf(reach.PairingChangedError);
    expect(sent.filter((s) => !s.url.endsWith('/health'))).toEqual([]);
  });

  test('v0_37_1 old sync cannot send new Vault data while the new pairing is still being saved', async () => {
    const { sent, store, client, reach } = setup(() => undefined);
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    const oldSync = client.apiForPairing(store.getCredentialGeneration());

    const secure = jest.requireMock<{ setItemAsync: jest.Mock }>('expo-secure-store');
    const { commitVaultPairing } = jest.requireMock<{ commitVaultPairing: jest.Mock }>('../db/vault-switch');
    const compact = Promise.withResolvers<void>();
    const remapped = Promise.withResolvers<void>();
    // Staging succeeds. Hold the last SecureStore write after the SQLite switch commits.
    secure.setItemAsync.mockImplementationOnce((key: string, value: string) => {
      mockSecure.set(key, value);
      return Promise.resolve();
    });
    secure.setItemAsync.mockImplementationOnce(async (key: string, value: string) => {
      remapped.resolve();
      await compact.promise;
      mockSecure.set(key, value);
    });
    const pairing = store.savePairing(PAIRING_B, true);
    try {
      await remapped.promise;
      expect(commitVaultPairing).toHaveBeenLastCalledWith('vault-b', true, 'device-b', undefined);
      const writes = [
        oldSync.pushObject(REMAPPED_OBJECT),
        oldSync.putAttachment('remapped-file', 'remapped-note', 'file:///memo.m4a', 'audio/mp4'),
        oldSync.putRomanizeOverrides({ overrides: [{ word: 'पूजा', latin: 'Pooja', updatedAt: 1 }] }),
      ];
      const results = await Promise.allSettled(writes);
      expect({ requests: sent.filter(({ method }) => method !== 'GET'), uploads: mockUpload.mock.calls }).toEqual({
        requests: [], uploads: [],
      });
      for (const result of results) {
        expect(result).toEqual({ status: 'rejected', reason: expect.any(reach.PairingChangedError) });
      }
    } finally {
      compact.resolve();
      await pairing;
    }

    await client.api.pushObject(REMAPPED_OBJECT);
    expect(sent.filter(({ method }) => method === 'POST')).toEqual([
      { url: 'http://10.0.0.2:7414/objects', method: 'POST', token: 'token-b' },
    ]);
  });

  test('v0_37_1 a native download finishing under the old pairing cannot hand back success', async () => {
    const { store, client, reach } = setup(() => undefined);
    await store.savePairing(PAIRING_A);
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    mockDownload.mockImplementationOnce(() => {
      started.resolve();
      return finished.promise;
    });
    const result = client.apiForPairing(store.getCredentialGeneration()).downloadAttachment('file-a', {} as never)
      .catch((e: unknown) => e);
    await started.promise;
    await store.savePairing(PAIRING_B);
    finished.resolve();
    expect(await result).toBeInstanceOf(reach.PairingChangedError);
  });
});

describe('v0.37.1 round 12: a write reads the desktop\'s protocol again first (review finding 6)', () => {
  test('v0_37_1 a desktop rolled back to a build without a sync protocol gets no write', async () => {
    let rolledBack = false;
    const { sent, store, client, compat } = setup((url, token) =>
      rolledBack && url.endsWith('/health') && token === 'token-a'
        ? Promise.resolve(json({ ok: true, vaultId: 'vault-a', desktopName: 'Desktop A' }))
        : undefined,
    );
    const now = jest.spyOn(Date, 'now');
    let clock = 1_000_000;
    now.mockImplementation(() => clock);
    try {
      await store.savePairing(PAIRING_A);
      await client.api.pushObject(OBJECT);
      expect(sent.filter((s) => s.method === 'POST')).toHaveLength(1);

      // Same address, same token: the desktop is now v0.17.0, which would take the write.
      rolledBack = true;
      clock += 5_000;
      await expect(client.api.pushObject(OBJECT)).rejects.toBeInstanceOf(compat.SyncPausedError);
      await expect(client.api.patchObject('n1', { title: 'x' } as never)).rejects.toBeInstanceOf(compat.SyncPausedError);
      expect(sent.filter((s) => s.method !== 'GET')).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  test('v0_37_1 a setting change is sent only after the protocol is read again', async () => {
    let rolledBack = false;
    const { sent, store, client } = setup((url, token) =>
      rolledBack && url.endsWith('/health') && token === 'token-a'
        ? Promise.resolve(json({ ok: true, vaultId: 'vault-a', desktopName: 'Desktop A' }))
        : undefined,
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { transcriptionModeStore } = require('../lib/transcription-mode-store') as typeof import('../lib/transcription-mode-store');
    const now = jest.spyOn(Date, 'now');
    let clock = 1_000_000;
    now.mockImplementation(() => clock);
    const puts = () => sent.filter((s) => s.method === 'PUT' && s.url.includes('/settings/transcription-mode'));
    try {
      await store.savePairing(PAIRING_A);
      await client.api.listTags();
      await flush();
      const sentBefore = puts().length;

      // Rolled back at the same address and token; the user changes the mode minutes later.
      rolledBack = true;
      clock += 5_000;
      await transcriptionModeStore.choose(transcriptionModeStore.get().mode === 'desktop' ? 'phone' : 'desktop');
      await client.pushTranscriptionMode();
      await flush();
      expect(puts()).toHaveLength(sentBefore);
      expect(transcriptionModeStore.get().pending).toBe(true);

      // The desktop is updated again: the change goes.
      rolledBack = false;
      clock += 5_000;
      await client.pushTranscriptionMode();
      await flush();
      expect(puts()).toHaveLength(sentBefore + 1);
    } finally {
      now.mockRestore();
    }
  });

  test('v0_37_1 a write whose protocol check gets no answer is not sent', async () => {
    let silent = false;
    const { sent, store, client, reach } = setup((url) =>
      silent && url.endsWith('/health') ? Promise.reject(new Error('no route to host')) : undefined,
    );
    const now = jest.spyOn(Date, 'now');
    let clock = 1_000_000;
    now.mockImplementation(() => clock);
    try {
      await store.savePairing(PAIRING_A);
      await client.api.listTags();
      silent = true;
      clock += 5_000;
      await expect(client.api.pushObject(OBJECT)).rejects.toBeInstanceOf(reach.DesktopUnreachableError);
      expect(sent.filter((s) => s.method === 'POST')).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });
});

describe('v0.37.1 settings replies after pairing changes', () => {
  const cases = [
    {
      path: '/settings/transcription-mode',
      select: async () => {
        const { transcriptionModeStore } = jest.requireActual<typeof import('../lib/transcription-mode-store')>('../lib/transcription-mode-store');
        await transcriptionModeStore.choose('desktop');
        return transcriptionModeStore.forScope(PAIRING_A.vaultId).get;
      },
      push: (client: typeof import('./client')) => client.pushTranscriptionMode(),
      oldAnswer: { mode: 'phone', changedAt: 100 },
    },
    {
      path: '/settings/partial-accept-after',
      select: async () => {
        const { partialAcceptStore } = jest.requireActual<typeof import('../lib/partial-accept-store')>('../lib/partial-accept-store');
        await partialAcceptStore.choose('6h');
        return partialAcceptStore.forScope(PAIRING_A.vaultId).get;
      },
      push: (client: typeof import('./client')) => client.pushPartialAcceptAfter(),
      oldAnswer: { value: 'never', changedAt: 100 },
    },
    {
      path: '/settings/hindi-script',
      select: async () => {
        const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
        await hindiScriptStore.choose('devanagari');
        return hindiScriptStore.forScope(PAIRING_A.vaultId).get;
      },
      push: (client: typeof import('./client')) => client.pushHindiScript(),
      oldAnswer: { value: 'latin', changedAt: 100 },
    },
  ];

  test.each(cases)('v0_37_1 a $path reply that finishes parsing after re-pair does not acknowledge a pending choice', async ({ path, select, push, oldAnswer }) => {
    const reading = Promise.withResolvers<void>();
    const body = Promise.withResolvers<unknown>();
    const response = json({});
    jest.spyOn(response, 'json').mockImplementation(() => {
      reading.resolve();
      return body.promise;
    });
    const { sent, store, client } = setup((url, token, method) =>
      url.endsWith(path) && token === 'token-a' && method === 'PUT' ? Promise.resolve(response) : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    await flush();
    const getSetting = await select();
    const pending = getSetting();
    expect(pending.pending).toBe(true);

    const send = push(client);
    await reading.promise;
    await store.savePairing(PAIRING_B);
    body.resolve(oldAnswer);

    await send;
    await client.api.listTags();
    await flush();
    expect(getSetting()).toEqual(pending);
    expect(sent.some((request) => request.url.endsWith(path) && request.token === 'token-b' && request.method === 'PUT')).toBe(false);
  });

  test('v0_37_1 Vault B adopts its own setting while an offline change remains pending for Vault A', async () => {
    const { sent, store, client } = setup((url, token) =>
      url.endsWith('/health') && token === 'token-b'
        ? Promise.resolve(health('vault-b', 'Desktop B', { partialAcceptAfter: '3d', partialAcceptAfterChangedAt: 100 }))
        : undefined,
    );
    const { partialAcceptStore } = jest.requireActual<typeof import('../lib/partial-accept-store')>('../lib/partial-accept-store');
    await store.savePairing(PAIRING_A);
    await partialAcceptStore.ready();
    await partialAcceptStore.choose('1h');

    await store.savePairing(PAIRING_B);
    await client.api.listTags();
    await flush();

    expect(partialAcceptStore.get()).toEqual({ value: '3d', changedAt: 100, pending: false });
    expect(partialAcceptStore.forScope(PAIRING_A.vaultId).get().pending).toBe(true);
    expect(sent.some((request) => request.url.endsWith('/settings/partial-accept-after') && request.method === 'PUT')).toBe(false);
  });

  test('v0_37_1 a health setting cannot be applied after re-pair while the store hydrates', async () => {
    const hydration = Promise.withResolvers<string | null>();
    const { store, client } = setup((url, token) =>
      url.endsWith('/health') && token === 'token-a'
        ? Promise.resolve(health('vault-a', 'Desktop A', { hindiScript: 'devanagari', hindiScriptChangedAt: 100 }))
        : undefined,
    );
    const storage = jest.requireMock<{ default: { getItem: jest.Mock } }>('@react-native-async-storage/async-storage');
    storage.default.getItem.mockImplementation((key: string) =>
      key === 'hindi-script.vault.vault-a' ? hydration.promise : Promise.resolve(null),
    );
    const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
    await store.savePairing(PAIRING_A);
    const ready = hindiScriptStore.forScope(PAIRING_A.vaultId).ready();
    await client.api.listTags();
    await store.savePairing(PAIRING_B);
    hydration.resolve(null);
    await ready;
    await flush();

    expect(hindiScriptStore.get().value).toBe('latin');
  });
});

describe('v0.37.1 a Vault remint and a disconnected credential cannot invalidate newer work', () => {
  test('v0_37_1 an authenticated remint invalidates a late answer even though the token is unchanged', async () => {
    let vaultId = 'vault-a';
    const page = holder();
    const { sent, store, client, reach } = setup((url, token) => {
      if (url.endsWith('/health') && token === 'token-a') return Promise.resolve(health(vaultId, 'Desktop A'));
      if (url.includes('/objects?')) return page.hold();
    });
    await store.savePairing(PAIRING_A);
    const generation = store.getCredentialGeneration();
    const oldClient = client.apiForPairing(generation);
    const pull = oldClient.listObjectsSince(0).catch((e: unknown) => e);
    await page.sent;

    vaultId = 'vault-reminted';
    await client.checkCachedRoute();
    expect((await store.loadPairing())?.vaultId).toBe('vault-reminted');
    expect(store.isCredentialCurrent(generation)).toBe(false);
    page.release(json({ objects: [], serverTime: 9876 }));
    expect(await pull).toBeInstanceOf(reach.PairingChangedError);

    await expect(oldClient.pushObject(OBJECT)).rejects.toBeInstanceOf(reach.PairingChangedError);
    await expect(client.api.pushObject(OBJECT)).resolves.toEqual([]);
    expect(sent.filter(({ method }) => method === 'POST')).toEqual([
      { method: 'POST', token: 'token-a', url: 'http://10.0.0.1:7414/objects' },
    ]);
  });

  test('v0_37_1 a mismatched local Vault blocks data requests and still allows Disconnect', async () => {
    const { sent, store, client } = setup(() => undefined);
    const db = jest.requireMock<{ getDataVaultId: jest.Mock; commitVaultIdChange: jest.Mock }>('../db/vault-switch');
    db.getDataVaultId.mockResolvedValue('another-local-vault');
    await store.savePairing(PAIRING_A);

    await expect(client.api.pushObject(OBJECT)).rejects.toThrow('Open Settings');
    await expect(client.api.listTags()).rejects.toThrow('Open Settings');
    await expect(client.syncCompatibilityNow()).rejects.toThrow('Open Settings');
    expect(db.commitVaultIdChange).not.toHaveBeenCalled();
    expect(sent.every(({ url }) => url.endsWith('/health'))).toBe(true);

    await expect(client.disconnectSelf(store.getCredentialGeneration())).resolves.toEqual({ status: 200 });
    expect(sent.at(-1)).toEqual({ url: 'http://10.0.0.1:7414/devices/me', method: 'DELETE', token: 'token-a' });
  });

  test('v0_37_1 an old Disconnect completion cannot use or evict the new pairing route', async () => {
    const start = Promise.withResolvers<void>();
    const fail = Promise.withResolvers<Response>();
    const { sent, store, client } = setup((url, token, method) => {
      if (url.endsWith('/devices/me') && token === 'token-a' && method === 'DELETE') {
        start.resolve();
        return fail.promise;
      }
    });
    await store.savePairing(PAIRING_A);
    const generation = store.getCredentialGeneration();
    const disconnect = client.disconnectSelf(generation);
    await start.promise;

    await store.savePairing(PAIRING_B);
    await client.api.listTags();
    fail.reject(new Error('old route lost'));
    await expect(disconnect).resolves.toBeNull();
    await expect(client.disconnectSelf(generation)).resolves.toBeNull();
    await client.api.listTags();

    expect(sent.filter(({ method }) => method === 'DELETE')).toEqual([
      { method: 'DELETE', token: 'token-a', url: 'http://10.0.0.1:7414/devices/me' },
    ]);
    expect(sent.filter(({ token, url }) => token === 'token-b' && url.endsWith('/health'))).toHaveLength(1);
  });
});

test('History stages bound to a previous pairing do not use the new desktop route', async () => {
  const { sent, store, client } = setup((url, token) => {
    if (url.endsWith('/health') && token === PAIRING_A.token) {
      return Promise.resolve(health(PAIRING_A.vaultId, PAIRING_A.desktopName, { lanFallbackEnabled: false }));
    }
    if (url.endsWith('/health') && token === PAIRING_B.token) {
      return Promise.resolve(health(PAIRING_B.vaultId, PAIRING_B.desktopName, { lanFallbackEnabled: false }));
    }
    if (url.endsWith('/versions')) return Promise.resolve(json({ versions: [] }));
  });
  await store.savePairing(PAIRING_A);
  const underA = store.getCredentialGeneration();
  await expect(client.fetchNoteVersions('n1', underA)).resolves.toEqual({ ok: true, value: [] });

  await store.savePairing(PAIRING_B);
  sent.length = 0;
  await expect(client.historyRouteGate(underA)).resolves.toBe('offline');
  await expect(client.fetchNoteVersions('n1', underA)).resolves.toEqual({ ok: false, reason: 'offline' });
  await expect(client.fetchNoteVersion('n1', 'v1', underA)).resolves.toEqual({ ok: false, reason: 'offline' });
  await expect(client.restoreNoteVersion('n1', 'v1', 123, underA)).resolves.toEqual({ kind: 'failed', reason: 'offline' });
  expect(sent).toEqual([]);
});

// v0.37.2 review round 2 (blocker 1, should-fix 2): a sync run's own work stops when a newer run
// replaces it. Its late probe adopts nothing (settings, desktop name), and a request or upload it
// was preparing is never dispatched. `owner` stands in for `() => isCurrentRun(gen)`.
describe('v0.37.2 a superseded sync run adopts and sends nothing more', () => {
  const renamed = (extra: Record<string, unknown> = {}) =>
    health('vault-a', 'Renamed Desktop', { hindiScript: 'devanagari', hindiScriptChangedAt: 100, ...extra });

  test.each([
    { current: true, adopted: true },
    { current: false, adopted: false },
  ])('v0_37_2 a route check answered after the run ended adopts nothing (run still current: $current)', async ({ current, adopted }) => {
    let holdHealth = false;
    const probe = holder();
    const { store, client } = setup((url, token) =>
      holdHealth && url.endsWith('/health') && token === 'token-a' ? probe.hold() : undefined,
    );
    const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    await flush();
    expect(hindiScriptStore.get().value).toBe('latin');

    let runIsCurrent = true;
    holdHealth = true;
    const check = client.checkCachedRoute(() => runIsCurrent);
    await probe.sent;
    runIsCurrent = current;
    probe.release(renamed());
    await check;
    await flush();

    expect(hindiScriptStore.get().value).toBe(adopted ? 'devanagari' : 'latin');
    expect((await store.loadPairing())?.desktopName).toBe(adopted ? 'Renamed Desktop' : 'Desktop A');
  });

  test('v0_37_2 a desktop name waiting its turn in the pairing store is not saved once the run is replaced', async () => {
    let renamedNow = false;
    const { store, client } = setup((url, token) =>
      renamedNow && url.endsWith('/health') && token === 'token-a' ? Promise.resolve(renamed()) : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    await flush();
    renamedNow = true;
    // The probe answers at once; the pairing store's read (inside its turn) is held.
    const secure = jest.requireMock<{ getItemAsync: jest.Mock }>('expo-secure-store');
    const read = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    secure.getItemAsync.mockImplementationOnce(async (k: string) => {
      reading.resolve();
      await read.promise;
      return mockSecure.get(k) ?? null;
    });
    let runIsCurrent = true;
    const check = client.checkCachedRoute(() => runIsCurrent);
    await reading.promise;
    runIsCurrent = false;
    read.resolve();
    await check;
    await flush();
    expect((await store.loadPairing())?.desktopName).toBe('Desktop A');
  });

  test('v0_37_2 a walk a superseded run started installs the route but adopts nothing', async () => {
    const probe = holder();
    const { store, client } = setup((url, token) => (url.endsWith('/health') && token === 'token-a' ? probe.hold() : undefined));
    const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
    await store.savePairing(PAIRING_A);
    let runIsCurrent = true;
    const run = client.apiForPairing(store.getCredentialGeneration(), () => runIsCurrent);
    const late = run.listTags().catch((e: unknown) => e);
    await probe.sent;
    runIsCurrent = false;
    probe.release(renamed());
    await late;
    await flush();
    expect(hindiScriptStore.get().value).toBe('latin');
    expect((await store.loadPairing())?.desktopName).toBe('Desktop A');
  });

  test('v0_37_2 a push paused in its protocol check is never dispatched once the run is replaced', async () => {
    let holdHealth = false;
    const probe = holder();
    const { sent, store, client, reach } = setup((url, token) =>
      holdHealth && url.endsWith('/health') && token === 'token-a' ? probe.hold() : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    let runIsCurrent = true;
    const run = client.apiForPairing(store.getCredentialGeneration(), () => runIsCurrent);
    holdHealth = true;
    const push = run.pushObject(OBJECT).catch((e: unknown) => e);
    await probe.sent;
    runIsCurrent = false;
    probe.release(health('vault-a', 'Desktop A'));
    const outcome = await push;
    expect(outcome).toBeInstanceOf(reach.SyncRunSupersededError);
    expect(sent.filter((r) => r.method === 'POST')).toEqual([]);
  });

  test('v0_37_2 an upload paused in its protocol check never starts the native transfer', async () => {
    let holdHealth = false;
    const probe = holder();
    const { store, client, reach } = setup((url, token) =>
      holdHealth && url.endsWith('/health') && token === 'token-a' ? probe.hold() : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    let runIsCurrent = true;
    const run = client.apiForPairing(store.getCredentialGeneration(), () => runIsCurrent);
    holdHealth = true;
    const upload = run.putAttachment('f1', 'n1', 'file:///memo.m4a', 'audio/mp4').catch((e: unknown) => e);
    await probe.sent;
    runIsCurrent = false;
    probe.release(health('vault-a', 'Desktop A'));
    expect(await upload).toBeInstanceOf(reach.SyncRunSupersededError);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  test('v0_37_2 the user\'s own requests (no run) are not affected', async () => {
    const { sent, store, client } = setup(() => undefined);
    await store.savePairing(PAIRING_A);
    await client.api.pushObject(OBJECT);
    expect(sent.filter((r) => r.method === 'POST')).toHaveLength(1);
  });
});

// v0.37.2 review round 3 (B1, S1, S2): the reviewer's three orderings, with the shipping client and
// pairing store. A sync run's late answers have no side effects, while the user's own work keeps
// its full power.
describe('v0.37.2 round 5: late answers of a superseded run', () => {
  const unauthorized = () => new Response('', { status: 401 });

  test('v0_37_2 a 401 that answers a superseded run after its successor synced keeps the pairing', async () => {
    const page = holder();
    const { store, client } = setup((url, token) => (url.includes('/objects?') && token === 'token-a' ? page.hold() : undefined));
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    const gen = store.getCredentialGeneration();
    let aCurrent = true;
    const runA = client.apiForPairing(gen, () => aCurrent);
    const late = runA.listObjectsSince(0).catch((e: unknown) => e);
    await page.sent;
    aCurrent = false;
    await expect(client.apiForPairing(gen, () => true).listTags()).resolves.toEqual([]);
    page.release(unauthorized());
    await late;
    await flush();
    expect(await store.loadPairing()).not.toBeNull();
  });

  test('v0_37_2 a current request\'s 401 still unpairs (the control)', async () => {
    let revoked = false;
    const { store, client } = setup((url, token) =>
      revoked && token === 'token-a' && !url.endsWith('/health') ? Promise.resolve(unauthorized()) : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    revoked = true;
    await expect(client.apiForPairing(store.getCredentialGeneration(), () => true).listTags()).rejects.toBeInstanceOf(
      client.UnauthorizedError,
    );
    await flush();
    expect(await store.loadPairing()).toBeNull();
  });

  test('v0_37_2 a revocation waiting its turn in the pairing store is dropped once its run is replaced', async () => {
    let revoked = false;
    const { store, client } = setup((url, token) =>
      revoked && token === 'token-a' && !url.endsWith('/health') ? Promise.resolve(unauthorized()) : undefined,
    );
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    // Another pairing-store operation holds the queue (its read is held).
    const secure = jest.requireMock<{ getItemAsync: jest.Mock }>('expo-secure-store');
    const read = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    secure.getItemAsync.mockImplementationOnce(async (k: string) => {
      reading.resolve();
      await read.promise;
      return mockSecure.get(k) ?? null;
    });
    const other = store.updateDesktopName('Desktop A again', 'token-a');
    await reading.promise;
    revoked = true;
    let current = true;
    const late = client.apiForPairing(store.getCredentialGeneration(), () => current).listTags().catch((e: unknown) => e);
    await flush();
    current = false;
    read.resolve();
    await other;
    await late;
    await flush();
    expect(await store.loadPairing()).not.toBeNull();
  });

  test('v0_37_2 a current caller that joined a superseded run\'s walk acts on a revocation from a walk of its own', async () => {
    const probe = holder();
    let first = true;
    const { sent, store, client } = setup((url, token) => {
      if (!url.endsWith('/health') || token !== 'token-a') return undefined;
      if (first) {
        first = false;
        return probe.hold();
      }
      return Promise.resolve(unauthorized());
    });
    await store.savePairing(PAIRING_A);
    let aCurrent = true;
    const runA = client.apiForPairing(store.getCredentialGeneration(), () => aCurrent).listTags().catch((e: unknown) => e);
    await probe.sent;
    aCurrent = false;
    const joiner = client.api.listTags().catch((e: unknown) => e);
    probe.release(unauthorized());
    await runA;
    expect(await joiner).toBeInstanceOf(client.UnauthorizedError);
    await flush();
    expect(sent.filter((r) => r.url.endsWith('/health'))).toHaveLength(2);
    expect(await store.loadPairing()).toBeNull();
  });

  test('v0_37_2 a setting resend a superseded run started is neither dispatched nor acknowledged; the user\'s own send goes', async () => {
    let holdHealth = 0;
    const probe = holder();
    const { sent, store, client } = setup((url, token) => {
      if (url.endsWith('/health') && token === 'token-a') {
        const body = health('vault-a', 'Desktop A', { hindiScript: 'latin', hindiScriptChangedAt: 100 });
        if (holdHealth === 2) {
          holdHealth = 0;
          return probe.hold().then(() => body);
        }
        if (holdHealth === 1) holdHealth = 2;
        return Promise.resolve(body);
      }
      if (url.endsWith('/settings/hindi-script')) return Promise.resolve(json({ value: 'devanagari', changedAt: Date.now() }));
      return undefined;
    });
    const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
    await store.savePairing(PAIRING_A);
    await client.api.listTags();
    await flush();
    await hindiScriptStore.forScope(PAIRING_A.vaultId).ready();
    hindiScriptStore.forScope(PAIRING_A.vaultId).choose('devanagari');
    expect(hindiScriptStore.forScope(PAIRING_A.vaultId).get().pending).toBe(true);

    let runIsCurrent = true;
    holdHealth = 1; // the route check answers; the resend's protocol re-read is held
    await client.checkCachedRoute(() => runIsCurrent);
    await probe.sent;
    runIsCurrent = false;
    probe.release(new Response());
    await flush();
    expect(sent.filter((r) => r.url.endsWith('/settings/hindi-script'))).toEqual([]);
    expect(hindiScriptStore.forScope(PAIRING_A.vaultId).get().pending).toBe(true);

    await client.pushHindiScript();
    await flush();
    expect(sent.filter((r) => r.url.endsWith('/settings/hindi-script'))).toHaveLength(1);
    expect(hindiScriptStore.forScope(PAIRING_A.vaultId).get().pending).toBe(false);
  });

  /** Review round 4 (SF2): the run's resend reaches the desktop, and its reply is held. */
  async function heldSettingReply() {
    const put = holder();
    let holdPut = true;
    const harness = setup((url, token, method) => {
      if (url.endsWith('/health') && token === 'token-a') {
        return Promise.resolve(health('vault-a', 'Desktop A', { hindiScript: 'latin', hindiScriptChangedAt: 100 }));
      }
      if (url.endsWith('/settings/hindi-script') && method === 'PUT') {
        const reply = json({ value: 'devanagari', changedAt: Date.now() });
        if (holdPut) {
          holdPut = false;
          return put.hold().then(() => reply);
        }
        return Promise.resolve(reply);
      }
      return undefined;
    });
    const { hindiScriptStore } = jest.requireActual<typeof import('../lib/hindi-script-store')>('../lib/hindi-script-store');
    await harness.store.savePairing(PAIRING_A);
    await harness.client.api.listTags();
    await flush();
    const scoped = hindiScriptStore.forScope(PAIRING_A.vaultId);
    await scoped.ready();
    scoped.choose('devanagari');
    let runIsCurrent = true;
    await harness.client.checkCachedRoute(() => runIsCurrent);
    await put.sent;
    const puts = () => harness.sent.filter((r) => r.url.endsWith('/settings/hindi-script'));
    return { ...harness, put, scoped, puts, supersede: () => (runIsCurrent = false) };
  }

  test('v0_37_2 a setting reply that lands after the probe\'s run was replaced is not adopted', async () => {
    const { client, put, scoped, puts, supersede } = await heldSettingReply();
    expect(puts()).toHaveLength(1);
    supersede();
    put.release(new Response());
    await flush();
    expect(scoped.get().pending).toBe(true);
    // The change is still the user's to send: one more PUT, then it is settled.
    await client.pushHindiScript();
    await flush();
    expect(puts()).toHaveLength(2);
    expect(scoped.get().pending).toBe(false);
  });

  test('v0_37_2 a user send that joined the run\'s loop keeps it going after the run is replaced', async () => {
    const { client, put, scoped, puts, supersede } = await heldSettingReply();
    const userSend = client.pushHindiScript();
    await flush();
    supersede();
    put.release(new Response());
    await userSend;
    await flush();
    expect(puts()).toHaveLength(1);
    expect(scoped.get().pending).toBe(false);
  });

  test('v0_37_2 a remint a superseded run\'s walk found: the current joiner succeeds and the identity converges', async () => {
    const probe = holder();
    let reminted = false;
    const { store, client } = setup((url, token) => {
      if (!url.endsWith('/health') || token !== 'token-a') return undefined;
      if (!reminted) {
        reminted = true;
        return probe.hold();
      }
      return Promise.resolve(health('vault-reminted', 'Desktop A'));
    });
    const { commitVaultIdChange } = jest.requireMock<{ commitVaultIdChange: jest.Mock }>('../db/vault-switch');
    commitVaultIdChange.mockClear();
    await store.savePairing(PAIRING_A);
    const gen = store.getCredentialGeneration();
    let aCurrent = true;
    const runA = client.apiForPairing(gen, () => aCurrent).listTags().catch((e: unknown) => e);
    await probe.sent;
    aCurrent = false;
    const joiner = client.api.listTags();
    probe.release(health('vault-reminted', 'Desktop A'));
    await runA;
    await expect(joiner).resolves.toEqual([]);
    // Not settled by the superseded run: the current caller's next check adopts it durably.
    await client.checkCachedRoute();
    await flush();
    expect(commitVaultIdChange).toHaveBeenCalledWith('vault-a', 'vault-reminted', expect.anything());
    expect((await store.loadPairing())?.vaultId).toBe('vault-reminted');
  });
});

describe('ios the client calls iOS needs, and Android does not get', () => {
  const setOS = (os: 'ios' | 'android') => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('react-native') as typeof import('react-native')).Platform.OS = os;
  };
  const BODY = { code: 'c', deviceName: 'phone', platform: 'ios' } as never;

  test.each([
    ['ios', '192.168.1.5', ['GET /health', 'POST /pair']],
    ['ios', '100.100.1.5', ['POST /pair']],
    ['android', '192.168.1.5', ['POST /pair']],
  ] as const)('ios pairing on %s at %s sends %j', async (os, addr, expected) => {
    const { sent, client } = setup((url) => (url.endsWith('/health') ? Promise.resolve(json({}, 401)) : undefined));
    setOS(os);
    await client.pairWithDesktop(addr, 7414, BODY);
    expect(sent.map((r) => `${r.method} ${r.url.replace(`http://${addr}:7414`, '')}`)).toEqual(expected);
    expect(sent.every((r) => r.token === null)).toBe(true);
  });

  test.each([
    ['ios', { sessionType: 'foreground' }],
    ['android', {}],
  ] as const)('ios an upload on %s adds %j', async (os, extra) => {
    const { store, client } = setup(() => undefined);
    setOS(os);
    await store.savePairing(PAIRING_A);
    await client.api.putAttachment('f1', 'n1', 'file:///memo.m4a', 'audio/mp4').catch(() => undefined);
    const [, options] = mockUpload.mock.calls[0] as unknown as [string, Record<string, unknown>];
    const { headers, httpMethod, uploadType, ...rest } = options;
    expect(httpMethod).toBe('PUT');
    expect(rest).toEqual(extra);
  });
});
