import {
  afterRouteCheck,
  createRecoveryEdge,
  createSharedWalk,
  DesktopUnreachableError,
  isDesktopUnreachable,
  PAGE_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  requestTimeoutMs,
  ROUTE_CHECK_TIMEOUT_MS,
  UNREACHABLE_HOLD_MS,
  pairingKey,
  stillUnreachable,
} from './reachability';

const pairing = { tsAddr: '100.102.140.112', lanAddr: null, port: 7415, vaultId: 'v1' };
const key = pairingKey(pairing);

describe('v0_31_1 an offline sync fails once, not once per item', () => {
  it('v0_31_1 a failed walk is believed for the rest of the run', () => {
    // The 2026-09-29 phone: nine requests in one offline run, each walking all three
    // transports again, ~90 s of "Syncing…" per attempt.
    const mark = { key, at: 1_000 };
    expect(stillUnreachable(mark, key, 1_000 + 1)).toBe(true);
    expect(stillUnreachable(mark, key, 1_000 + UNREACHABLE_HOLD_MS - 1)).toBe(true);
  });

  it('v0_31_1 the verdict expires, and never carries over to a new pairing', () => {
    const mark = { key, at: 1_000 };
    expect(stillUnreachable(mark, key, 1_000 + UNREACHABLE_HOLD_MS)).toBe(false);
    expect(stillUnreachable(mark, pairingKey({ ...pairing, vaultId: 'v2' }), 1_001)).toBe(false);
    expect(stillUnreachable(null, key, 1_001)).toBe(false);
    // Short enough that the next 60 s sync, and the command channel's 15 s retry, walk.
    expect(UNREACHABLE_HOLD_MS).toBeLessThan(15_000);
  });
});

describe('v0_31_8 no sync request waits on a dead address', () => {
  it('v0_31_8 a small call gets the default limit, a page a longer one, a transfer none', () => {
    // The 2026-09-30 phone: the run's first request went to the address cached while
    // online, had no limit, and "Syncing…" lasted ~150 s in airplane mode.
    expect(requestTimeoutMs()).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs({ timeoutMs: undefined })).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs({ timeoutMs: PAGE_TIMEOUT_MS })).toBe(PAGE_TIMEOUT_MS);
    expect(requestTimeoutMs({ rawBody: new Uint8Array(1) })).toBeNull();
    expect(requestTimeoutMs({ timeoutMs: null })).toBeNull();
  });

  it('v0_31_8 a caller that cancels from outside keeps its own wait', () => {
    // The command channel parks ~25 s on purpose; a timeout would cut it every time.
    expect(requestTimeoutMs({ signal: {} })).toBeNull();
    expect(requestTimeoutMs({ signal: {}, timeoutMs: 5_000 })).toBeNull();
  });

  it('v0_31_8 the limits fit inside the run they protect', () => {
    // Route check + one walk (3 s Tailscale + 5 s mDNS) must stay near the ~10 s the
    // checklist asks for; a small call must fail before the 15 s channel retry.
    expect(ROUTE_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
    expect(REQUEST_TIMEOUT_MS).toBeLessThan(15_000);
    expect(PAGE_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
  });
});

describe('v0_31_8 "desktop unreachable" ends the run with one error', () => {
  it('v0_31_8 only a failed walk counts, and its text is unchanged', () => {
    const e = new DesktopUnreachableError();
    expect(isDesktopUnreachable(e)).toBe(true);
    expect(e).toBeInstanceOf(Error);
    // Last error and the desktop's report keep the sentence they always had.
    expect(String(e)).toBe('Error: desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)');
    expect(isDesktopUnreachable(new Error('no answer from the desktop within 10 s'))).toBe(false);
    expect(isDesktopUnreachable('desktop unreachable')).toBe(false);
  });
});

describe('v0_31_8 the desktop coming back starts a sync', () => {
  it('v0_31_8 fires once, on the first success after a failure', () => {
    const edge = createRecoveryEdge();
    expect(edge.found()).toBe(false); // launch: found, never lost
    edge.failed();
    edge.failed();
    expect(edge.found()).toBe(true);
    expect(edge.found()).toBe(false); // every later request is not "back again"
  });
});

describe('v0_31_14 one walk at a time', () => {
  it('v0_31_14 callers during a walk share it, and the next one starts fresh', async () => {
    // The Stream's 4 s media query asked once per photo or memo, all at once, and each
    // started its own probe and its own mDNS scan on the one native module.
    const shared = createSharedWalk<string>();
    let started = 0;
    let finish: (v: string) => void = () => {};
    const start = () => {
      started += 1;
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    };
    const a = shared(key, start);
    const b = shared(key, start);
    expect(started).toBe(1);
    finish('route');
    await expect(a).resolves.toBe('route');
    await expect(b).resolves.toBe('route');
    void shared(key, start);
    expect(started).toBe(2);
  });

  it('v0_31_14 a failed walk is shared too, and is not kept', async () => {
    const shared = createSharedWalk<string>();
    let started = 0;
    const start = () => {
      started += 1;
      return Promise.reject(new DesktopUnreachableError());
    };
    const a = shared(key, start);
    const b = shared(key, start);
    await expect(a).rejects.toBeInstanceOf(DesktopUnreachableError);
    await expect(b).rejects.toBeInstanceOf(DesktopUnreachableError);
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
    void shared(pairingKey({ ...pairing, vaultId: 'v2' }), start);
    expect(started).toBe(2);
  });
});

describe('v0_31_19 a route check refreshes what the route knows', () => {
  // The desktop's privacy switch, as the probe that established this route saw it.
  const route = { base: 'http://100.102.140.112:7415', token: 'tok', vaultId: 'v1', lanFallbackEnabled: false };

  it('v0_31_19 a fallback switched on while the phone stays connected is adopted', () => {
    // Nothing drops a route that keeps answering, so this check is the only chance to
    // notice. Before v0.31.19 the fresh value was discarded and `remoteSearch` went on
    // sending queries over the cleartext LAN for the rest of the session.
    const next = afterRouteCheck(route, { result: 'ok', lanFallbackEnabled: true, vaultId: 'v1' });
    expect(next?.lanFallbackEnabled).toBe(true);
    // The address and the credential are not the probe's to change.
    expect(next?.base).toBe(route.base);
    expect(next?.token).toBe('tok');
  });

  it('v0_31_19 an answer that says nothing new keeps the very same object', () => {
    // `checkCachedRoute` guards its write with `cached === route`; a fresh copy every
    // minute would still be correct, but identity is what that guard reads.
    expect(afterRouteCheck(route, { result: 'ok', lanFallbackEnabled: false, vaultId: 'v1' })).toBe(route);
  });

  it('v0_31_19 a re-minted vaultId is adopted too', () => {
    // v0.30.2: our token was accepted, so this is our Vault under a new id. Keeping the
    // old one would make the next genuine 401 look like another Vault answering.
    const next = afterRouteCheck(route, { result: 'ok', lanFallbackEnabled: false, vaultId: 'v2' });
    expect(next?.vaultId).toBe('v2');
  });

  it('v0_31_19 anything other than ok drops the route', () => {
    expect(afterRouteCheck(route, { result: 'unreachable', lanFallbackEnabled: true, vaultId: 'v1' })).toBeNull();
    expect(afterRouteCheck(route, { result: 'unauthorized', lanFallbackEnabled: true, vaultId: 'v1' })).toBeNull();
  });
});
