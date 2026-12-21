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
