import { deriveSyncState, formatAgo, formatSyncStatusLine } from './sync-state';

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
