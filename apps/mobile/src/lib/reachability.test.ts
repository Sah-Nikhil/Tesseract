import {
  afterRouteCheck, createRecoveryEdge, createSharedWalk, DesktopUnreachableError,
  isDesktopUnreachable, pairingKey, requestTimeoutMs, stillUnreachable, syncFailureText,
  UNREACHABLE_HOLD_MS, REQUEST_TIMEOUT_MS, PAGE_TIMEOUT_MS, ROUTE_CHECK_TIMEOUT_MS,
} from './reachability';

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
