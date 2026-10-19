import {
  afterRouteCheck, createRecoveryEdge, createSharedWalk, DesktopUnreachableError,
  isConnectionFailure, isDesktopUnreachable, pairingKey, requestTimeoutMs, stillUnreachable,
  syncFailureStatus, syncFailureText,
  UNREACHABLE_HOLD_MS, REQUEST_TIMEOUT_MS, PAGE_TIMEOUT_MS, ROUTE_CHECK_TIMEOUT_MS,
} from './reachability';
import { connectionFailureMessage } from './pairing-payload';
import {
  AnotherVaultError, ApiError, PairingChangedError, UnauthorizedError, WrongDesktopKeyError,
} from './connection-errors';

const pairing = { desktopEndpointId: 'desktop-key', vaultId: 'vault-a' };
const key = pairingKey(pairing);

describe('v0_32 reachability over the pinned desktop key', () => {
  it('v0_32 holds an unreachable verdict for ten seconds and never across pairings', () => {
    const mark = { key, at: 1_000 };
    expect(stillUnreachable(mark, key, 1_001)).toBe(true);
    expect(stillUnreachable(mark, key, 1_000 + UNREACHABLE_HOLD_MS)).toBe(false);
    expect(stillUnreachable(mark, pairingKey({ ...pairing, desktopEndpointId: 'new-key' }), 1_001)).toBe(false);
  });

  it('v0_32 shares the dial for concurrent requests', async () => {
    const shared = createSharedWalk<string>();
    let starts = 0;
    let finish: (value: string) => void = () => {};
    const start = () => { starts++; return new Promise<string>((resolve) => { finish = resolve; }); };
    const first = shared(key, start);
    const second = shared(key, start);
    expect(starts).toBe(1);
    finish('connected');
    await expect(first).resolves.toBe('connected');
    await expect(second).resolves.toBe('connected');
    void shared(key, start);
    expect(starts).toBe(2);
  });

  it('v0_32 announces only the first recovery after failure', () => {
    const edge = createRecoveryEdge();
    expect(edge.found()).toBe(false);
    edge.failed();
    expect(edge.found()).toBe(true);
    expect(edge.found()).toBe(false);
  });

  it('v0_32 keeps request limits and an actionable unreachable sentence', () => {
    expect(requestTimeoutMs()).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs({ timeoutMs: PAGE_TIMEOUT_MS })).toBe(PAGE_TIMEOUT_MS);
    expect(requestTimeoutMs({ signal: {} })).toBeNull();
    expect(isDesktopUnreachable(new DesktopUnreachableError())).toBe(true);
    expect(new DesktopUnreachableError().message).toContain('desktop');
  });

  it('v0_32 keeps the cached route when Vault facts agree, and updates a changed Vault id', () => {
    const route = { base: 'iroh://desktop-key', token: 't', vaultId: 'vault-a' };
    expect(afterRouteCheck(route, { result: 'ok', vaultId: 'vault-a' })).toBe(route);
    expect(afterRouteCheck(route, { result: 'ok', vaultId: 'vault-b' })).toMatchObject({ vaultId: 'vault-b', token: 't' });
    expect(afterRouteCheck(route, { result: 'wrong-key', vaultId: 'vault-a' })).toBeNull();
  });
  it('v0_31_8 a small call gets the default limit, a page a longer one, a transfer none', () => {
    expect(requestTimeoutMs()).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs({ timeoutMs: undefined })).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs({ timeoutMs: PAGE_TIMEOUT_MS })).toBe(PAGE_TIMEOUT_MS);
    expect(requestTimeoutMs({ rawBody: new Uint8Array(1) })).toBeNull();
    expect(requestTimeoutMs({ timeoutMs: null })).toBeNull();
  });
  it('v0_31_8 a caller that cancels from outside keeps its own wait', () => {
    expect(requestTimeoutMs({ signal: {} })).toBeNull();
    expect(requestTimeoutMs({ signal: {}, timeoutMs: 5_000 })).toBeNull();
  });
  it('v0_31_8 the limits fit inside the run they protect', () => {
    expect(ROUTE_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
    expect(REQUEST_TIMEOUT_MS).toBeLessThan(15_000);
    expect(PAGE_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
  });
  it('v0_31_14 a failed walk is shared too, and is not kept', async () => {
    const shared = createSharedWalk<string>();
    let started = 0;
    const start = () => {
      started += 1;
      return Promise.reject(new DesktopUnreachableError());
    };
    const first = shared(key, start);
    const second = shared(key, start);
    await expect(first).rejects.toBeInstanceOf(DesktopUnreachableError);
    await expect(second).rejects.toBeInstanceOf(DesktopUnreachableError);
    expect(started).toBe(1);
    await shared(key, start).catch(() => {});
    expect(started).toBe(2);
  });
  it('v0_31_14 a walk for another pairing never answers this one', () => {
    const shared = createSharedWalk<string>();
    let started = 0;
    const start = () => {
      started += 1;
      return new Promise<string>(() => {});
    };
    void shared(key, start);
    void shared(pairingKey({ ...pairing, vaultId: 'vault-b' }), start);
    expect(started).toBe(2);
  });
  it('v0_31_19 an answer that says nothing new keeps the very same object', () => {
    const route = { base: 'iroh://desktop-key', token: 't', vaultId: 'vault-a' };
    expect(afterRouteCheck(route, { result: 'ok', vaultId: 'vault-a' })).toBe(route);
  });
  it('v0_31_19 anything other than ok drops the route', () => {
    const route = { base: 'iroh://desktop-key', token: 't', vaultId: 'vault-a' };
    for (const result of ['unreachable', 'unauthorized', 'another-vault', 'wrong-key'] as const) {
      expect(afterRouteCheck(route, { result, vaultId: 'vault-a' })).toBeNull();
    }
  });
});

// Stage B device run, finding 3: the sync sheet's Last error read "Error: Couldn’t reach
// your desktop. …"; D11's sentence stands alone.
describe('v0_32 the stored status of a failed run', () => {
  it('v0_32 an unreachable desktop is D11 sentence alone, no Error: prefix', () => {
    expect(syncFailureText(new DesktopUnreachableError())).toBe(
      'Couldn’t reach your desktop. Open Tesseract there and try again.',
    );
  });

  it('v0_32 any other failure keeps its error name', () => {
    expect(syncFailureText(new TypeError('bad row'))).toBe('TypeError: bad row');
    expect(syncFailureText('plain')).toBe('plain');
  });
});

// Device run r7d: with the wrong desktop key the sync sheet's Last error read
// "Error: This doesn't look like your desktop. Re-pair to continue. (also: tags: Error: …;
// collections: Error: …)". Each D11 failure is its sentence, once. Review r9 (L1): these
// are the classes `api/client.ts` throws (`lib/connection-errors.ts`), not stand-ins.

describe('v0_32 every D11 failure is its sentence alone', () => {
  const failures: [string, () => Error][] = [
    ['unreachable', () => new DesktopUnreachableError()],
    ['unauthorized', () => new UnauthorizedError('this device is no longer paired with the desktop')],
    ['another-vault', () => new AnotherVaultError()],
    ['wrong-key', () => new WrongDesktopKeyError()],
  ];

  it.each(failures)('v0_32 %s reads as the bare sentence', (kind, make) => {
    const sentence = connectionFailureMessage(kind as Parameters<typeof connectionFailureMessage>[0]);
    expect(isConnectionFailure(make())).toBe(true);
    expect(syncFailureText(make())).toBe(sentence);
    expect(syncFailureStatus(make(), [])).toBe(sentence);
    // The same failure caught by earlier steps is not repeated.
    expect(syncFailureStatus(make(), [`tags: ${String(make())}`, `collections: ${String(make())}`])).toBe(sentence);
  });

  it('v0_32 the r7d wrong-key status is one sentence', () => {
    const wrongKey = new WrongDesktopKeyError();
    expect(syncFailureStatus(wrongKey, [`tags: ${String(wrongKey)}`, `collections: ${String(wrongKey)}`])).toBe(
      "This doesn't look like your desktop. Re-pair to continue.",
    );
  });

  it('v0_32 a different failure caught on the way still shows', () => {
    const wrongKey = new WrongDesktopKeyError();
    expect(syncFailureStatus(wrongKey, ['push a: TypeError: bad row', `tags: ${String(wrongKey)}`])).toBe(
      "This doesn't look like your desktop. Re-pair to continue. (also: push a: TypeError: bad row)",
    );
    // Thrown by something else, every caught failure stays as it was.
    expect(syncFailureStatus(new TypeError('bad row'), [`tags: ${String(wrongKey)}`])).toBe(
      "TypeError: bad row (also: tags: Error: This doesn't look like your desktop. Re-pair to continue.)",
    );
  });

  it('v0_32 the classes are known by class, whatever their message', () => {
    const renamed = new WrongDesktopKeyError();
    renamed.message = 'wrapped: ' + renamed.message;
    expect(isConnectionFailure(renamed)).toBe(true);
    const unauthorized = new UnauthorizedError(null);
    expect(unauthorized).toBeInstanceOf(ApiError);
    expect(unauthorized.status).toBe(401);
  });

  it('v0_32 other errors are not connection failures', () => {
    expect(isConnectionFailure(new Error('API error 500'))).toBe(false);
    expect(isConnectionFailure(new ApiError(500, null))).toBe(false);
    // Review r9 (L2): a refusal of the previous pairing's token, after a re-pair.
    expect(isConnectionFailure(new PairingChangedError())).toBe(false);
    expect(isConnectionFailure(connectionFailureMessage('wrong-key'))).toBe(false);
    expect(syncFailureStatus(new Error('API error 500'), [])).toBe('Error: API error 500');
  });
});
