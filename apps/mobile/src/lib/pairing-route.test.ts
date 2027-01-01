import {
  INITIAL_PAIRING_SNAPSHOT,
  disconnectFailureMessage,
  disconnectOutcome,
  gateKnows,
  justPaired,
  nextPairingSnapshot,
  pairingRedirect,
  type PairingSnapshot,
} from './pairing-route';

describe('v0_31_1 a new pairing syncs at once', () => {
  it('v0_31_1 fires on unpaired → paired only', () => {
    // A re-pair kept the last session's "Sync failed" until the next 60 s tick.
    expect(justPaired(false, true)).toBe(true);
    // The launch read is not news: the launch has its own sync.
    expect(justPaired(null, true)).toBe(false);
    expect(justPaired(true, true)).toBe(false);
    expect(justPaired(true, false)).toBe(false);
  });
});

// v0.30.2: the gate's decisions. The blank-gray-screen-after-scan bug was the gate acting
// on a stale "unpaired" while the tabs were already mounted; these pin what it may do.

const paired: PairingSnapshot = { paired: true, wasPaired: true, reason: null };
const neverPaired: PairingSnapshot = { paired: false, wasPaired: false, reason: null };
const revoked: PairingSnapshot = { paired: false, wasPaired: true, reason: 'revoked' };
const disconnected: PairingSnapshot = { paired: false, wasPaired: true, reason: 'disconnected' };

describe('v0_30_2 pairingRedirect', () => {
  it('never redirects on an unknown pairing (the first read has not landed)', () => {
    expect(pairingRedirect(INITIAL_PAIRING_SNAPSHOT, '/')).toBeNull();
  });

  it('leaves a paired app wherever it is, including the tabs it was just sent to', () => {
    expect(pairingRedirect(paired, '/')).toBeNull();
    expect(pairingRedirect(paired, '/pairing')).toBeNull();
  });

  it('sends a never-paired app to the plain pairing screen', () => {
    expect(pairingRedirect(neverPaired, '/')).toBe('/pairing');
  });

  it('sends a revoked app to the pairing screen WITH its reason', () => {
    expect(pairingRedirect(revoked, '/timeline')).toBe('/pairing?reason=revoked');
  });

  it('does nothing once already on the pairing screen', () => {
    expect(pairingRedirect(revoked, '/pairing')).toBeNull();
    expect(pairingRedirect(neverPaired, '/pairing')).toBeNull();
  });
});

describe('v0_46 a new phone starts with the first run', () => {
  it('v0_46 it goes to /welcome from anywhere, and is left alone there and on the scanner', () => {
    expect(pairingRedirect(neverPaired, '/', true)).toBe('/welcome');
    expect(pairingRedirect(neverPaired, '/tour', true)).toBe('/welcome');
    expect(pairingRedirect(neverPaired, '/welcome', true)).toBeNull();
    expect(pairingRedirect(neverPaired, '/pairing', true)).toBeNull();
  });

  it('v0_46 it goes nowhere until it is known, or the scanner would be reached first', () => {
    expect(pairingRedirect(neverPaired, '/', null)).toBeNull();
    // A revoked phone has nothing to wait for.
    expect(pairingRedirect(revoked, '/', null)).toBe('/pairing?reason=revoked');
  });

  it('v0_46 a phone that once held a Vault goes straight to the scanner', () => {
    expect(pairingRedirect(neverPaired, '/', false)).toBe('/pairing');
    expect(pairingRedirect(neverPaired, '/welcome', false)).toBe('/pairing');
  });

  it('v0_46 revoked during the first run, the reason wins over the welcome', () => {
    expect(pairingRedirect(revoked, '/welcome', true)).toBe('/pairing?reason=revoked');
    expect(pairingRedirect(paired, '/welcome', true)).toBeNull();
  });

  it('v0_46 the navigator waits for that answer, and once up is never taken down', () => {
    expect(gateKnows(INITIAL_PAIRING_SNAPSHOT, null)).toBe(false);
    expect(gateKnows(neverPaired, null)).toBe(false);
    expect(gateKnows(neverPaired, false)).toBe(true);
    // Everything that can follow while it is up, with the answer never asked for or known.
    for (const later of [paired, revoked, disconnected]) for (const answer of [null, true, false]) expect(gateKnows(later, answer)).toBe(true);
  });
});

describe('v0_30_2 nextPairingSnapshot', () => {
  it('keeps identity when nothing changed, so useSyncExternalStore does not re-render', () => {
    expect(nextPairingSnapshot(paired, true)).toBe(paired);
    expect(nextPairingSnapshot(revoked, false)).toBe(revoked);
  });

  it('makes wasPaired sticky across an unpair', () => {
    const after = nextPairingSnapshot(paired, false);
    expect(after).toEqual({ paired: false, wasPaired: true, reason: 'revoked' });
  });

  it('a first read of "unpaired" is never-paired, not revoked', () => {
    expect(nextPairingSnapshot(INITIAL_PAIRING_SNAPSHOT, false)).toEqual(neverPaired);
  });
});

describe('v0_30_3 the unpair reason', () => {
  it("the phone's own Disconnect is not reported as a revoke", () => {
    const after = nextPairingSnapshot(paired, false, 'disconnected');
    expect(after).toEqual(disconnected);
    expect(pairingRedirect(after, '/settings')).toBe('/pairing?reason=disconnected');
  });

  it('pairing again clears the reason', () => {
    expect(nextPairingSnapshot(disconnected, true)).toEqual(paired);
  });

  it('a fresh install has no reason even if one is passed', () => {
    expect(nextPairingSnapshot(INITIAL_PAIRING_SNAPSHOT, false, 'disconnected').reason).toBeNull();
  });
});

describe('v0_30_3 disconnectOutcome', () => {
  it('2xx is done', () => {
    expect(disconnectOutcome({ status: 204 })).toBe('done');
    expect(disconnectOutcome({ status: 200 })).toBe('done');
  });

  it('401 is done: the desktop had already cut this phone off', () => {
    expect(disconnectOutcome({ status: 401 })).toBe('done');
  });

  it('404/405 is an older desktop that has no such route', () => {
    expect(disconnectOutcome({ status: 404 })).toBe('outdated');
    expect(disconnectOutcome({ status: 405 })).toBe('outdated');
  });

  it('no answer, or a server error, is unreachable, never done', () => {
    expect(disconnectOutcome(null)).toBe('unreachable');
    expect(disconnectOutcome({ status: 500 })).toBe('unreachable');
    expect(disconnectOutcome({ status: 403 })).toBe('unreachable');
  });

  it('the failure sentence names the device-limit consequence in both cases', () => {
    for (const o of ['unreachable', 'outdated'] as const) {
      expect(disconnectFailureMessage(o)).toMatch(/device limit/);
      expect(disconnectFailureMessage(o)).toMatch(/still list this phone/);
    }
    expect(disconnectFailureMessage('unreachable')).toMatch(/try again/i);
    expect(disconnectFailureMessage('outdated')).not.toMatch(/try again/i);
  });
});
