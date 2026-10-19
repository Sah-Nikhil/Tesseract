import {
  classifyProbe, connectionFailureMessage, pairFailureMessage, pairingIdentity,
  isTerminalAuthFailure, parsePairingPayload, parseStoredPairing, refusedByAnotherVault, validEndpointId,
  storedPairingNeedsUpgrade, pairingReasonBanner,
} from './pairing-payload';
import endpointFixture from '../../../../packages/shared/src/fixtures/iroh-endpoint.json';

const ID = endpointFixture.endpointId;
const qr = { v: 2, endpointId: ID, relayUrl: 'https://relay.example/', addrs: ['192.168.1.9:7414'],
  vaultId: 'vault-a', code: 'code-a' };
const stored = { desktopEndpointId: ID, relayUrl: null, addrs: ['192.168.1.9:7414'],
  vaultId: 'vault-a', token: 'token-a', deviceId: 'device-a', desktopName: null };

describe('v0_32 QR v2 and stored pairing', () => {
  it('v0_32 accepts exact v2 fields and refuses missing versions or malformed desktop keys', () => {
    expect(ID).toMatch(/^[0-9a-f]{64}$/);
    expect(endpointFixture.shortCode).toBe(ID.slice(0, 8).toUpperCase());
    expect(parsePairingPayload(JSON.stringify(qr))).toEqual(qr);
    expect(parsePairingPayload(JSON.stringify({ ...qr, v: undefined }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: undefined }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: 'not-a-key' }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: ID.toUpperCase() }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: 'r5mn4yvyw2dnhnj3o2kbx3tvchn2gvd6mkeyhm3pfqxmftdcl3za' }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: ID.slice(0, 63) }))).toBeNull();
    expect(parsePairingPayload(JSON.stringify({ ...qr, endpointId: `${ID}0` }))).toBeNull();
    expect(validEndpointId(ID)).toBe(true);
  });

  it('v0_32 rejects a v1 stored blob and keeps the pinned key independent of address hints', () => {
    expect(parseStoredPairing(JSON.stringify({ ...stored, desktopEndpointId: undefined }))).toBeNull();
    expect(storedPairingNeedsUpgrade(JSON.stringify({ ...stored, desktopEndpointId: undefined }))).toBe(true);
    expect(storedPairingNeedsUpgrade('{broken')).toBe(false);
    expect(parseStoredPairing(JSON.stringify(stored))).toEqual(stored);
    for (const invalid of [ID.toUpperCase(), ID.slice(0, 63), `${ID}0`,
      'r5mn4yvyw2dnhnj3o2kbx3tvchn2gvd6mkeyhm3pfqxmftdcl3za']) {
      expect(parseStoredPairing(JSON.stringify({ ...stored, desktopEndpointId: invalid }))).toBeNull();
    }
    expect(pairingIdentity({ ...stored, addrs: ['10.0.0.9:2222'] })).toBe(pairingIdentity(stored));
    expect(pairingIdentity({ ...stored, desktopEndpointId: 'a'.repeat(64) })).not.toBe(pairingIdentity(stored));
  });
  it('v0_21 rejects junk and non-JSON', () => {
    expect(parsePairingPayload('not json at all')).toBeNull();
    expect(parsePairingPayload('{}')).toBeNull();
    expect(parseStoredPairing(null)).toBeNull();
    expect(parseStoredPairing('')).toBeNull();
    expect(parseStoredPairing('{oh no')).toBeNull();
  });
  it('v0_30_3 a pairing stored before v0.30.3 has no name and is still a pairing', () => {
    const { desktopName: _name, ...withoutName } = stored;
    expect(parseStoredPairing(JSON.stringify(withoutName))?.desktopName).toBeNull();
  });
  it('v0_30_3 keeps a stored name, and treats a blank one as none', () => {
    expect(parseStoredPairing(JSON.stringify({ ...stored, desktopName: 'NIKHIL-PC' }))?.desktopName).toBe('NIKHIL-PC');
    expect(parseStoredPairing(JSON.stringify({ ...stored, desktopName: '  ' }))?.desktopName).toBeNull();
  });
});

describe('v0_32 four connection failure classes', () => {
  it('v0_32 maps all four classes to distinct sentences, with the wrong key never blamed on networking', () => {
    const classes = ['unreachable', 'unauthorized', 'another-vault', 'wrong-key'] as const;
    const sentences = classes.map(connectionFailureMessage);
    expect(new Set(sentences).size).toBe(4);
    expect(sentences[3]).toBe("This doesn't look like your desktop. Re-pair to continue.");
    expect(sentences[3]).not.toMatch(/network|reach|Wi-Fi/i);
    expect(pairFailureMessage({ status: 0, kind: 'wrong-key' })).toBe(sentences[3]);
  });

  it('v0_32 distinguishes authenticated 401 and another Vault', () => {
    expect(classifyProbe(401)).toBe('unauthorized');
    expect(classifyProbe(200)).toBe('ok');
    expect(classifyProbe(503)).toBe('unreachable');
    expect(refusedByAnotherVault('vault-b', 'vault-a')).toBe(true);
    expect(refusedByAnotherVault('vault-a', 'vault-a')).toBe(false);
  });

  it('v0_32 keeps pairing approval refusals distinct', () => {
    expect(pairFailureMessage({ status: 403 })).toContain('declined');
    expect(pairFailureMessage({ status: 409, body: '{"error":"Device limit reached"}' })).toBe('Device limit reached');
    expect(pairFailureMessage({ status: 410 })).toContain('expired');
  });
  it('v0_21 treats the 2xx range as ok and nothing else', () => {
    for (const status of [200, 201, 204, 299]) expect(classifyProbe(status)).toBe('ok');
    for (const status of [199, 300, 302, 400, 500]) expect(classifyProbe(status)).not.toBe('ok');
  });
  it('v0_21 only a 401 kills the stored pairing', () => {
    expect(isTerminalAuthFailure(401)).toBe(true);
    for (const status of [200, 403, 404, 408, 409, 410, 500, 502, 503]) {
      expect(isTerminalAuthFailure(status)).toBe(false);
    }
  });
  it('v0_21 passes the desktop’s 409 reason through, without the JSON', () => {
    const body = JSON.stringify({ error: 'This Vault already has its maximum of 2 paired device(s).' });
    const message = pairFailureMessage({ status: 409, body });
    expect(message).toBe('This Vault already has its maximum of 2 paired device(s).');
    expect(message).not.toContain('{');
  });
  it('v0_21 falls back when a 409 carries nothing useful', () => {
    expect(pairFailureMessage({ status: 409 })).toContain('couldn’t accept');
    expect(pairFailureMessage({ status: 409, body: '' })).toContain('couldn’t accept');
    expect(pairFailureMessage({ status: 409, body: 'plain text reason' })).toBe('plain text reason');
  });
  it('keeps the old reading for a desktop too old to name itself', () => {
    expect(refusedByAnotherVault(null, 'vault-a')).toBe(false);
    expect(refusedByAnotherVault('', 'vault-a')).toBe(false);
  });
  it('v0_21 gives each outcome its own sentence', () => {
    const seen = new Set<string>();
    for (const status of [401, 403, 408, 409, 410, 500]) {
      const message = pairFailureMessage({ status });
      expect(message.length).toBeGreaterThan(0);
      expect(seen.has(message)).toBe(false);
      seen.add(message);
    }
    expect(seen.has(pairFailureMessage(null))).toBe(false);
  });
});

// Stage B device run, finding 3: after Disconnect or Reset desktop identity on the desktop,
// the pairing screen said its own older sentence instead of D11's.
describe('v0_32 pairing screen banners', () => {
  it("v0_32 a revoked Device sees D11's not-paired sentence, the same one the sync sheet uses", () => {
    expect(pairingReasonBanner('revoked')).toBe(
      'This Device is no longer paired with your desktop. Scan a new Pairing Code to reconnect.',
    );
    expect(pairingReasonBanner('revoked')).toBe(connectionFailureMessage('unauthorized'));
  });

  it("v0_32 the upgrade and this phone's own Disconnect keep their sentences", () => {
    expect(pairingReasonBanner('upgraded')).toBe(
      'Tesseract now uses an end-to-end encrypted connection to your desktop. Scan a new Pairing Code to reconnect.',
    );
    expect(pairingReasonBanner('disconnected')).toContain('Your notes are still on this phone.');
    expect(pairingReasonBanner(undefined)).toBeUndefined();
    expect(pairingReasonBanner('something-else')).toBeUndefined();
  });
});
