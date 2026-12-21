import { SYNC_PROTOCOL, SYNC_PROTOCOL_HEADER, syncCompatFromHealth } from '@tesseract/shared';

import { pushPendingRows } from './push-loop';
import { deriveSyncHealth, formatSyncStatusLine, syncHealthLabel } from './sync-state';
import {
  acceptCompat,
  authHeaders,
  compatFor,
  gateRequest,
  isSyncPaused,
  nextSendOrder,
  routeKey,
  SyncPausedError,
} from './sync-compat';

// v0.37.1 round 10 (ADR-0059): the phone syncs only with a desktop on its own sync protocol.

describe('v0_37_1 round 10 every request names this phone’s protocol', () => {
  it('v0_37_1 the headers carry the token and the protocol', () => {
    expect(authHeaders('tok')).toEqual({ Authorization: 'Bearer tok', [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL) });
  });
});

describe('v0_37_1 round 10 the gate before every request', () => {
  const older = syncCompatFromHealth({ ok: true, version: '0.17.0' }); // a released desktop

  it('v0_37_1 a desktop that names no protocol gets nothing that reads or writes the Vault', () => {
    for (const [m, p] of [
      ['POST', '/objects'],
      ['GET', '/objects?since=0&limit=500'],
      ['PUT', '/attachments/a'],
      ['GET', '/tombstones?since=0'],
      ['PUT', '/romanize-overrides'],
      ['POST', '/objects/o/tags'],
    ] as const) {
      expect(() => gateRequest(older, m, p, 'STUDIO-PC')).toThrow(SyncPausedError);
    }
    try {
      gateRequest(older, 'POST', '/objects', 'STUDIO-PC');
    } catch (e) {
      expect(isSyncPaused(e) && e.update).toBe('desktop');
      expect((e as Error).message).toContain('update Tesseract on STUDIO-PC');
    }
  });

  it('v0_37_1 the routes about the phone itself stay open, so it can report, wait and disconnect', () => {
    for (const [m, p] of [
      ['GET', '/health'],
      ['POST', '/devices/me/sync-report'],
      ['GET', '/devices/me/commands'],
      ['DELETE', '/devices/me'],
    ] as const) {
      expect(() => gateRequest(older, m, p)).not.toThrow();
    }
  });

  it('v0_37_1 the same protocol passes; no answer read yet fails closed', () => {
    expect(() => gateRequest({ ok: true }, 'POST', '/objects')).not.toThrow();
    expect(() => gateRequest(null, 'POST', '/objects')).toThrow(SyncPausedError);
    expect(() => gateRequest({ ok: false, update: 'phone' }, 'GET', '/objects')).toThrow(/update Tesseract on this phone/);
  });
});

describe('v0_37_1 round 10 a pause keeps every unsent row', () => {
  it('v0_37_1 a refusal mid-run ends the push loop and clears nothing', async () => {
    const rows = [1, 2, 3].map((n) => ({ id: `r${n}`, type: 'note', title: null, content: `x${n}`, modifiedAt: n }));
    const sent: string[] = [];
    const cleared: string[] = [];
    let calls = 0;
    const run = pushPendingRows(rows, {
      send: (row) => {
        calls += 1;
        if (calls === 2) return Promise.reject(new SyncPausedError('desktop', 'STUDIO-PC'));
        sent.push(row.id);
        return Promise.resolve({ ...row });
      },
      conflictOf: () => null,
      // `api/sync.ts`'s `endsRun`: no desktop, or another protocol.
      isUnreachable: (e) => isSyncPaused(e),
      delivered: (row) => {
        cleared.push(row.id);
        return Promise.resolve();
      },
      keepRefused: () => Promise.resolve(),
    });
    await expect(run).rejects.toBeInstanceOf(SyncPausedError);
    expect(sent).toEqual(['r1']);
    expect(cleared).toEqual(['r1']);
    expect(calls).toBe(2); // r3 is never sent; r2 and r3 keep needs_push
  });
});

describe('v0_37_1 round 10 the status says which device to update', () => {
  const status = new SyncPausedError('desktop', 'STUDIO-PC').message;

  it('v0_37_1 a paused sync is its own health, not a failure', () => {
    const base = { syncing: false, pendingCount: 4, lastSyncAt: 1, lastSyncStatus: status };
    expect(deriveSyncHealth(base)).toBe('paused');
    expect(deriveSyncHealth({ ...base, syncing: true })).toBe('syncing');
    expect(deriveSyncHealth({ ...base, lastSyncStatus: 'Error: API error 426' })).toBe('failed');
    expect(syncHealthLabel('paused')).toBe('Update needed');
  });

  it('v0_37_1 the Stream header keeps the pending count and points to the details', () => {
    expect(formatSyncStatusLine({ pendingCount: 4, lastSyncAt: 1, lastSyncStatus: status })).toBe(
      '4 pending — update needed, tap for details',
    );
    expect(formatSyncStatusLine({ pendingCount: 0, lastSyncAt: 1, lastSyncStatus: status })).toBe(
      'Sync paused — update needed, tap for details',
    );
  });
});

// Review of round 10, finding 1: one global compatibility let any late answer overwrite it. The
// route in use (A) refused this phone (426); a `/health` probe sent before that refusal, or one of
// a route already replaced (B), arrived after it and reopened the gate.
describe('v0_37_1 round 10 a late answer never reopens the gate', () => {
  const A = routeKey({ base: 'http://100.64.0.2:7414', token: 't' });
  const B = routeKey({ base: 'http://192.168.1.5:7414', token: 't' });

  it('v0_37_1 a probe sent before a refusal, answered after it, is ignored', () => {
    const probeSent = nextSendOrder();
    const requestSent = nextSendOrder();
    const refused = acceptCompat(null, A, { route: A, compat: { ok: false, update: 'desktop' }, sentOrder: requestSent });
    expect(refused).not.toBeNull();
    // The earlier probe's compatible answer lands now.
    expect(acceptCompat(refused, A, { route: A, compat: { ok: true }, sentOrder: probeSent })).toBeNull();
    expect(compatFor(refused, A)).toEqual({ ok: false, update: 'desktop' });
    expect(() => gateRequest(compatFor(refused, A), 'POST', '/objects')).toThrow(SyncPausedError);
    // A probe sent after the refusal (the desktop was updated since) is believed.
    const later = acceptCompat(refused, A, { route: A, compat: { ok: true }, sentOrder: nextSendOrder() });
    expect(compatFor(later, A)).toEqual({ ok: true });
  });

  it('v0_37_1 an answer about a route no longer in use is ignored, and says nothing about the new one', () => {
    const onA = acceptCompat(null, A, { route: A, compat: { ok: false, update: 'phone' }, sentOrder: nextSendOrder() });
    // B is in use now; A's late compatible probe changes nothing.
    expect(acceptCompat(onA, B, { route: A, compat: { ok: true }, sentOrder: nextSendOrder() })).toBeNull();
    // And what was learned on A is not read for B: nothing is known there yet, so the gate is shut.
    expect(compatFor(onA, B)).toBeNull();
    expect(() => gateRequest(compatFor(onA, B), 'GET', '/objects')).toThrow(SyncPausedError);
    // No route in use believes nothing.
    expect(acceptCompat(onA, null, { route: A, compat: { ok: true }, sentOrder: nextSendOrder() })).toBeNull();
  });
});
