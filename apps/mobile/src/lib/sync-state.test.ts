import {
  deriveSyncHealth,
  deriveSyncState,
  formatAgo,
  formatSyncStatusLine,
  syncHealthLabel,
} from './sync-state';

describe('v0_12 deriveSyncState', () => {
  it('pending while the object row itself is unpushed', () => {
    expect(deriveSyncState(true, false)).toBe('pending');
    // Object flag wins even with the attachment also queued — push order is
    // object-then-binary, so this is the earlier stage.
    expect(deriveSyncState(true, true)).toBe('pending');
  });

  it('uploading once the row is pushed but the binary is not', () => {
    expect(deriveSyncState(false, true)).toBe('uploading');
  });

  it('synced when both flags are clear', () => {
    expect(deriveSyncState(false, false)).toBe('synced');
  });
});

describe('v0_12 formatSyncStatusLine', () => {
  const NOW = new Date(2026, 6, 15, 12, 0, 0).getTime();

  it('pending count wins over the last-sync timestamp', () => {
    expect(
      formatSyncStatusLine({ pendingCount: 3, lastSyncAt: NOW - 5_000, lastSyncStatus: 'ok', now: NOW }),
    ).toBe('3 pending');
  });

  it('annotates pending with a failure', () => {
    expect(
      formatSyncStatusLine({
        pendingCount: 1,
        lastSyncAt: NOW - 5_000,
        lastSyncStatus: 'Error: desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)',
        now: NOW,
      }),
    ).toBe('1 pending — sync failed, tap for details');
  });

  it('never-synced fresh install', () => {
    expect(formatSyncStatusLine({ pendingCount: 0, lastSyncAt: null, lastSyncStatus: null, now: NOW })).toBe(
      'Not synced yet',
    );
  });

  it('clean sync shows relative time', () => {
    expect(
      formatSyncStatusLine({ pendingCount: 0, lastSyncAt: NOW - 2 * 60_000, lastSyncStatus: 'ok', now: NOW }),
    ).toBe('Synced · 2m ago');
  });

  it('failure with nothing pending still surfaces', () => {
    expect(
      formatSyncStatusLine({ pendingCount: 0, lastSyncAt: NOW - 60_000, lastSyncStatus: 'boom', now: NOW }),
    ).toBe('Sync failed — tap for details');
  });
});

describe('v0_12 formatAgo', () => {
  const NOW = 1_000_000_000;
  it.each([
    [NOW - 30_000, 'just now'],
    [NOW - 90_000, '1m ago'],
    [NOW - 59 * 60_000, '59m ago'],
    [NOW - 3 * 3_600_000, '3h ago'],
    [NOW - 26 * 3_600_000, '1d ago'],
  ])('%i → %s', (then, expected) => {
    expect(formatAgo(then, NOW)).toBe(expected);
  });

  it('clock skew (future timestamp) clamps to just now', () => {
    expect(formatAgo(NOW + 10_000, NOW)).toBe('just now');
  });
});

describe('v0_19_3 deriveSyncHealth', () => {
  const NOW = new Date(2026, 6, 28, 12, 0, 0).getTime();
  const base = { syncing: false, pendingCount: 0, lastSyncAt: NOW, lastSyncStatus: 'ok' };

  it('syncing outranks a stale failure', () => {
    // The dot must not stay red over a run that is at this moment fixing it.
    expect(deriveSyncHealth({ ...base, syncing: true, lastSyncStatus: 'boom' })).toBe('syncing');
  });

  it('syncing outranks a backlog', () => {
    expect(deriveSyncHealth({ ...base, syncing: true, pendingCount: 12 })).toBe('syncing');
  });

  it('an error outranks the backlog it caused', () => {
    // Items stuck *because* sync is failing is one problem, not two.
    expect(deriveSyncHealth({ ...base, pendingCount: 12, lastSyncStatus: 'boom' })).toBe('failed');
  });

  it('failed even when nothing is queued', () => {
    // A pull can fail with an empty push queue — still red.
    expect(deriveSyncHealth({ ...base, pendingCount: 0, lastSyncStatus: 'boom' })).toBe('failed');
  });

  it('never, before the first attempt', () => {
    expect(deriveSyncHealth({ ...base, lastSyncAt: null, lastSyncStatus: null })).toBe('never');
  });

  it('never beats a backlog', () => {
    // Freshly installed with captures already queued: "not synced yet" is the
    // honest story, not "waiting" as if a working link were in place.
    expect(
      deriveSyncHealth({ ...base, pendingCount: 3, lastSyncAt: null, lastSyncStatus: null }),
    ).toBe('never');
  });

  it('pending when the last run was clean and work arrived after it', () => {
    expect(deriveSyncHealth({ ...base, pendingCount: 2 })).toBe('pending');
  });

  it('ok when clean and empty', () => {
    expect(deriveSyncHealth(base)).toBe('ok');
  });
});

describe('v0_19_3 syncHealthLabel', () => {
  it('names every health', () => {
    expect(syncHealthLabel('syncing')).toBe('Syncing…');
    expect(syncHealthLabel('failed')).toBe('Sync failed');
    expect(syncHealthLabel('pending')).toBe('Waiting to sync');
    expect(syncHealthLabel('ok')).toBe('Connected');
    expect(syncHealthLabel('never')).toBe('Not synced yet');
  });
});
