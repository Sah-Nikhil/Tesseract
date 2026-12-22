import { describe, expect, it } from 'bun:test';

import {
  isSyncPausedStatus,
  routeOpenToAnyProtocol,
  SYNC_PROTOCOL,
  SYNC_PROTOCOL_REFUSED,
  syncCompatFromHealth,
  syncCompatFromRefusal,
  syncPausedMessage,
} from './sync-protocol';

describe('v0_37_1 round 10 the sync protocol (ADR-0059)', () => {
  it('v0_37_1 a desktop syncs only on the same protocol', () => {
    expect(syncCompatFromHealth({ syncProtocol: SYNC_PROTOCOL })).toEqual({ ok: true });
    expect(syncCompatFromHealth({ syncProtocol: SYNC_PROTOCOL + 1 })).toEqual({ ok: false, update: 'phone' });
    expect(syncCompatFromHealth({ syncProtocol: SYNC_PROTOCOL - 1 })).toEqual({ ok: false, update: 'desktop' });
  });

  it('v0_37_1 a desktop that names no protocol is older, and a body that does not parse fails closed', () => {
    // Every released desktop answers /health with `version` and no `syncProtocol`.
    expect(syncCompatFromHealth({ ok: true, vaultId: 'v', version: '0.17.0' })).toEqual({ ok: false, update: 'desktop' });
    expect(syncCompatFromHealth(null)).toEqual({ ok: false, update: 'desktop' });
    expect(syncCompatFromHealth({ syncProtocol: '1' })).toEqual({ ok: false, update: 'desktop' });
    expect(syncCompatFromHealth({ syncProtocol: 1.5 })).toEqual({ ok: false, update: 'desktop' });
  });

  it('v0_37_1 a 426 refusal names the device to update; anything else is not a refusal', () => {
    const body = { error: SYNC_PROTOCOL_REFUSED, update: 'phone', desktopProtocol: 2, phoneProtocol: 1 };
    expect(syncCompatFromRefusal(426, body)).toEqual({ ok: false, update: 'phone' });
    expect(syncCompatFromRefusal(426, JSON.stringify({ ...body, update: 'desktop' }))).toEqual({ ok: false, update: 'desktop' });
    expect(syncCompatFromRefusal(400, body)).toBeNull();
    expect(syncCompatFromRefusal(426, 'Upgrade Required')).toBeNull();
    expect(syncCompatFromRefusal(426, { error: 'other', update: 'phone' })).toBeNull();
    expect(syncCompatFromRefusal(426, { ...body, update: 'none' })).toBeNull();
  });

  it('v0_37_1 only the routes about the phone itself stay open', () => {
    expect(routeOpenToAnyProtocol('GET', '/health')).toBe(true);
    expect(routeOpenToAnyProtocol('post', '/devices/me/sync-report')).toBe(true);
    expect(routeOpenToAnyProtocol('GET', '/devices/me/commands?wait=25')).toBe(true);
    expect(routeOpenToAnyProtocol('DELETE', '/devices/me')).toBe(true);
    for (const [m, p] of [
      ['GET', '/objects?since=0'],
      ['POST', '/objects'],
      ['PATCH', '/objects/x'],
      ['PUT', '/attachments/a'],
      ['GET', '/attachments/a'],
      ['GET', '/tombstones?since=0'],
      ['PUT', '/romanize-overrides'],
      ['PUT', '/settings/hindi-script'],
      ['POST', '/health'],
    ] as const) {
      expect(routeOpenToAnyProtocol(m, p)).toBe(false);
    }
  });

  it('v0_37_1 the paused status names the device to update and says nothing is lost', () => {
    const older = syncPausedMessage('desktop', 'STUDIO-PC');
    expect(older).toContain('update Tesseract on STUDIO-PC');
    expect(older).toContain('stay on this phone');
    expect(syncPausedMessage('desktop', '  ')).toContain('update Tesseract on your desktop');
    expect(syncPausedMessage('phone', 'STUDIO-PC')).toContain('update Tesseract on this phone. STUDIO-PC runs a newer version');
    expect(isSyncPausedStatus(older)).toBe(true);
    expect(isSyncPausedStatus('Error: API error 426')).toBe(false);
    expect(isSyncPausedStatus(null)).toBe(false);
  });
});
