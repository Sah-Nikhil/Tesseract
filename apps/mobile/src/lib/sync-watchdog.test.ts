import { isSyncStalled, SYNC_STALL_MS, SyncStalledError, syncStalled } from './sync-watchdog';

describe('v0_31_14 a sync run that stops moving is abandoned', () => {
  it('v0_31_14 a run with no step marked for the limit is stalled', () => {
    // 2026-10-01: an offline run sat on "Syncing…" for 4+ minutes and every later
    // trigger joined it.
    const progress = { at: 1_000, step: 'push 1/1', transferring: false };
    expect(syncStalled(progress, 1_000 + SYNC_STALL_MS - 1)).toBe(false);
    expect(syncStalled(progress, 1_000 + SYNC_STALL_MS)).toBe(true);
  });

  it('v0_31_14 a file transfer is never cut off by the watch', () => {
    // A 190 MB video over a slow link legitimately takes minutes; the native client
    // ends a transfer whose connection stalls by itself.
    const progress = { at: 1_000, step: 'upload 1/1', transferring: true };
    expect(syncStalled(progress, 1_000 + SYNC_STALL_MS * 10)).toBe(false);
  });

  it('v0_31_14 the limit is above every step that makes no mark of its own', () => {
    // A 30 s Object page, and a walk: a 3 s probe and a 5 s mDNS scan.
    expect(SYNC_STALL_MS).toBeGreaterThan(30_000 + 3_000 + 5_000);
  });

  it('v0_31_14 Last error says where the run stopped', () => {
    const e = new SyncStalledError('pull page 2');
    expect(e.message).toBe(`sync stopped: no progress for ${SYNC_STALL_MS / 1000} s (at pull page 2)`);
    expect(isSyncStalled(e)).toBe(true);
    expect(isSyncStalled(new Error('x'))).toBe(false);
  });
});
