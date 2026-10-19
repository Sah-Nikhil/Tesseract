import {
  INITIAL_PAIRING_SNAPSHOT,
  disconnectFailureMessage,
  disconnectFailureTitle,
  disconnectOutcome,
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
  it('v0_32 sends an upgraded pairing to its explanation', () => {
    const upgraded = nextPairingSnapshot(INITIAL_PAIRING_SNAPSHOT, false, 'upgraded');
    expect(pairingRedirect(upgraded, '/')).toBe('/pairing?reason=upgraded');
  });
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

describe('v0_32 disconnect failures', () => {
  it('v0_32 keeps the wrong desktop key and another Vault distinct from unreachable', () => {
    expect(disconnectFailureMessage('wrong-key')).toBe("This doesn't look like your desktop. Re-pair to continue.");
    expect(disconnectFailureMessage('another-vault')).toContain('another Vault');
    expect(disconnectFailureMessage('unreachable')).toContain('reach');
  });

  // Device run r7d: "Couldn’t reach your desktop" sat over the wrong-key sentence.
  it('v0_32 the sheet title follows the failure', () => {
    expect(disconnectFailureTitle('unreachable')).toBe('Couldn’t reach your desktop');
    for (const outcome of ['wrong-key', 'another-vault', 'outdated'] as const) {
      expect(disconnectFailureTitle(outcome)).toBe('Your desktop can’t be told');
    }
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
