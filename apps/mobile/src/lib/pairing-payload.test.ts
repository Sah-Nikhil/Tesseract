import {
  classifyProbe,
  isTerminalAuthFailure,
  pairFailureMessage,
  parsePairingPayload,
  parseStoredPairing,
  refusedByAnotherVault,
} from './pairing-payload';

/** v0.32: a real-looking iroh EndpointId (lowercase base32 of a 32-byte key, as
 *  `iroh_http_core::base32_encode` writes it in the desktop's QR). */
const IROH_ID = 'r5mn4yvyw2dnhnj3o2kbx3tvchn2gvd6mkeyhm3pfqxmftdcl3za';

describe('v0_30_2 refusedByAnotherVault', () => {
  it('keeps the credential when a different Vault refuses it', () => {
    expect(refusedByAnotherVault('vault-new', 'vault-paired')).toBe(true);
  });

  it('is a real revocation when our own Vault refuses', () => {
    expect(refusedByAnotherVault('vault-paired', 'vault-paired')).toBe(false);
  });

  it('keeps the old reading for a desktop too old to name itself', () => {
    expect(refusedByAnotherVault(null, 'vault-paired')).toBe(false);
    expect(refusedByAnotherVault('', 'vault-paired')).toBe(false);
  });
});

// v0.21 (ADR-0032). These three functions are the parts of pairing that fail
// *quietly* — a QR accepted that shouldn't be, a dead credential treated as live, or
// a refusal shown as a network problem. The interesting cases are all negative ones.

describe('v0_21 parsePairingPayload', () => {
  const valid = JSON.stringify({
    tsAddr: '100.64.1.2',
    lanAddr: '192.168.1.9',
    port: 7414,
    vaultId: 'vault-1',
    code: 'a'.repeat(32),
  });

  it('v0_21 accepts a v0.21 payload', () => {
    expect(parsePairingPayload(valid)).toEqual({
      tsAddr: '100.64.1.2',
      lanAddr: '192.168.1.9',
      port: 7414,
      vaultId: 'vault-1',
      code: 'a'.repeat(32),
    });
  });

  // The pre-v0.21 QR carried `token` and no `code`. Scanning an old screenshot of one
  // must fail here rather than produce a payload with `code: undefined` that the
  // desktop would then reject with a confusing 401.
  it('v0_21 rejects a pre-v0.21 QR carrying a token instead of a code', () => {
    const legacy = JSON.stringify({
      tsAddr: '100.64.1.2',
      lanAddr: null,
      port: 7414,
      vaultId: 'vault-1',
      token: 'deadbeef',
    });
    expect(parsePairingPayload(legacy)).toBeNull();
  });

  it('v0_21 rejects junk and non-JSON', () => {
    expect(parsePairingPayload('not json at all')).toBeNull();
    expect(parsePairingPayload('{}')).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ port: '7414', code: 'x', vaultId: 'v' }))).toBeNull();
  });

  // v0.32 Stage A: a desktop built with `iroh-proto` adds two fields. Old phones ignore
  // them; this one keeps them, and an old QR still parses to exactly what it did.
  it('v0_32 keeps the iroh fields when the QR has them, and adds none when it does not', () => {
    const irohQr = JSON.stringify({
      ...JSON.parse(valid),
      irohId: IROH_ID,
      irohAddrs: ['https://relay.example./', '192.168.1.9:51234', 42],
    });
    expect(parsePairingPayload(irohQr)).toMatchObject({
      code: 'a'.repeat(32),
      irohId: IROH_ID,
      irohAddrs: ['https://relay.example./', '192.168.1.9:51234'],
    });
    const plain = parsePairingPayload(valid);
    expect(plain && 'irohId' in plain).toBe(false);
    expect(plain && 'irohAddrs' in plain).toBe(false);
  });

  // A desktop with the LAN fallback off sends `lanAddr: null` (v0.21 D14). That is a
  // valid code with exactly one transport, not a malformed one.
  it('v0_21 accepts a code with no LAN address', () => {
    const tailscaleOnly = JSON.stringify({
      tsAddr: '100.64.1.2',
      lanAddr: null,
      port: 7414,
      vaultId: 'vault-1',
      code: 'c'.repeat(32),
    });
    expect(parsePairingPayload(tailscaleOnly)?.lanAddr).toBeNull();
  });
});

describe('v0_21 parseStoredPairing', () => {
  it('v0_21 accepts a v0.21 credential', () => {
    const stored = JSON.stringify({
      tsAddr: null,
      lanAddr: '192.168.1.9',
      port: 7414,
      vaultId: 'vault-1',
      token: 'f'.repeat(64),
      deviceId: 'dev-1',
    });
    expect(parseStoredPairing(stored)?.deviceId).toBe('dev-1');
  });

  // D12: this is the upgrade path. A blob written before v0.21 has a token the
  // desktop no longer has any record of. Accepting it produces an app that looks
  // paired and 401s on first contact; rejecting it sends the user to the pairing
  // screen with an explanation.
  it('v0_21 rejects a pre-v0.21 blob that has a token but no deviceId', () => {
    const legacy = JSON.stringify({
      tsAddr: '100.64.1.2',
      lanAddr: '192.168.1.9',
      port: 7414,
      vaultId: 'vault-1',
      token: 'deadbeef',
    });
    expect(parseStoredPairing(legacy)).toBeNull();
  });

  it('v0_21 treats an absent or corrupt store as unpaired', () => {
    expect(parseStoredPairing(null)).toBeNull();
    expect(parseStoredPairing('')).toBeNull();
    expect(parseStoredPairing('{oh no')).toBeNull();
  });
});

describe('v0_30_3 the stored desktop name', () => {
  const base = { tsAddr: null, lanAddr: null, port: 7414, vaultId: 'v', token: 't', deviceId: 'd' };

  it('a pairing stored before v0.30.3 has no name and is still a pairing', () => {
    const p = parseStoredPairing(JSON.stringify(base));
    expect(p).not.toBeNull();
    expect(p?.desktopName).toBeNull();
  });

  it('keeps a stored name, and treats a blank one as none', () => {
    expect(parseStoredPairing(JSON.stringify({ ...base, desktopName: 'NIKHIL-PC' }))?.desktopName).toBe('NIKHIL-PC');
    expect(parseStoredPairing(JSON.stringify({ ...base, desktopName: '  ' }))?.desktopName).toBeNull();
  });

  // v0.32 Stage A: the iroh fields survive SecureStore, so a prototype build keeps
  // dialling iroh after a restart; a pairing without them gains no keys.
  it('v0_32 keeps a stored irohId and its addresses', () => {
    const p = parseStoredPairing(JSON.stringify({ ...base, irohId: IROH_ID, irohAddrs: ['10.0.0.2:4433'] }));
    expect(p?.irohId).toBe(IROH_ID);
    expect(p?.irohAddrs).toEqual(['10.0.0.2:4433']);
    const old = parseStoredPairing(JSON.stringify(base));
    expect(old && 'irohId' in old).toBe(false);
  });
});

describe('v0_21 classifyProbe', () => {
  // THE bug this release fixes on the phone side. `probeHealth` returned a bare
  // boolean, so "revoked" and "laptop is off" were the same value — which is how a
  // perfectly working network came to be reported as "desktop unreachable (tried
  // Tailscale, LAN, and mDNS rediscovery)".
  it('v0_21 separates a rejection from an unreachable desktop', () => {
    expect(classifyProbe(401)).toBe('unauthorized');
    expect(classifyProbe(200)).toBe('ok');
    expect(classifyProbe(503)).toBe('unreachable');
    expect(classifyProbe(404)).toBe('unreachable');
    expect(classifyProbe(401)).not.toBe(classifyProbe(503));
  });

  it('v0_21 treats the 2xx range as ok and nothing else', () => {
    for (const s of [200, 201, 204, 299]) expect(classifyProbe(s)).toBe('ok');
    for (const s of [199, 300, 302, 400, 500]) expect(classifyProbe(s)).not.toBe('ok');
  });
});

describe('v0_21 isTerminalAuthFailure', () => {
  // Deliberately narrow. Widening this un-pairs a working device on a transient
  // fault — the phone would silently drop a credential it still needs, and the user
  // would be sent to re-scan a QR for a laptop that was merely busy.
  it('v0_21 only a 401 kills the stored pairing', () => {
    expect(isTerminalAuthFailure(401)).toBe(true);
    // 403 is the pairing route saying "the desktop declined THIS request" — it says
    // nothing about an already-paired device.
    expect(isTerminalAuthFailure(403)).toBe(false);
    for (const s of [200, 404, 408, 409, 410, 500, 502, 503]) {
      expect(isTerminalAuthFailure(s)).toBe(false);
    }
  });
});

describe('v0_21 pairFailureMessage', () => {
  // The bug this exists to prevent: every outcome rendering as one `String(e)`, so
  // "your laptop declined this" and "your Wi-Fi is down" read identically.
  it('v0_21 gives each outcome its own sentence', () => {
    const seen = new Set<string>();
    for (const status of [401, 403, 408, 409, 410, 500]) {
      const msg = pairFailureMessage({ status });
      expect(msg.length).toBeGreaterThan(0);
      expect(seen.has(msg)).toBe(false);
      seen.add(msg);
    }
    const offline = pairFailureMessage(null);
    expect(seen.has(offline)).toBe(false);
  });

  // No answer at all is a different event from a refusal, and only this one should
  // send the user to look at their network.
  it('v0_21 only blames the network when there was no answer', () => {
    expect(pairFailureMessage(null)).toContain('Wi-Fi');
    expect(pairFailureMessage({ status: 403 })).not.toContain('Wi-Fi');
    expect(pairFailureMessage({ status: 403 })).toContain('declined');
  });

  // 409 covers three refusals the phone cannot tell apart, so the desktop's own
  // sentence has to survive — unwrapped from the `{"error": ...}` envelope.
  it('v0_21 passes the desktop’s 409 reason through, without the JSON', () => {
    const body = JSON.stringify({ error: 'This Vault already has its maximum of 2 paired device(s).' });
    const msg = pairFailureMessage({ status: 409, body });
    expect(msg).toBe('This Vault already has its maximum of 2 paired device(s).');
    expect(msg).not.toContain('{');
  });

  it('v0_21 falls back when a 409 carries nothing useful', () => {
    expect(pairFailureMessage({ status: 409 })).toContain('couldn’t accept');
    expect(pairFailureMessage({ status: 409, body: '' })).toContain('couldn’t accept');
    expect(pairFailureMessage({ status: 409, body: 'plain text reason' })).toBe('plain text reason');
  });
});
