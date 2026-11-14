import {
  downloadStatusError, headerRecord, irohBase, irohErrorCode, irohPeerOf,
  IrohUnavailableError, isIrohBase, pathOnBase, routeTrace,
} from './iroh-route';
import { downloadFailure } from './attachment-transfer';
import { isDesktopUnreachable } from './reachability';
import endpointFixture from '../../../../packages/shared/src/fixtures/iroh-endpoint.json';

const ID = endpointFixture.endpointId;
const peer = { id: ID, addrs: ['192.168.1.9:7414'], relayUrl: 'https://relay.example/' };

describe('v0_32 iroh route', () => {
  it('v0_32 maps the QR v2 and stored pairing to the same native peer', () => {
    expect(irohPeerOf({ v: 2, endpointId: ID, addrs: peer.addrs,
      relayUrl: peer.relayUrl, vaultId: 'v', code: 'c' })).toEqual(peer);
    expect(irohPeerOf({ desktopEndpointId: ID, addrs: peer.addrs,
      relayUrl: peer.relayUrl, vaultId: 'v', token: 't', deviceId: 'd',
      desktopName: null })).toEqual(peer);
  });

  it('v0_32 uses an iroh base only for URL construction and extracts attachment paths', () => {
    const base = irohBase(peer);
    expect(isIrohBase(base)).toBe(true);
    expect(pathOnBase(base + '/attachments/a?objectId=o', base)).toBe('/attachments/a?objectId=o');
    expect(pathOnBase('other/attachments/a', base)).toBeNull();
  });

  it('v0_32 classifies native errors by code and keeps unavailable as a reachability failure', () => {
    expect(irohErrorCode({ code: 'ERR_IROH_WRONG_KEY' })).toBe('ERR_IROH_WRONG_KEY');
    expect(irohErrorCode(new Error('offline'))).toBeNull();
    expect(isDesktopUnreachable(new IrohUnavailableError())).toBe(true);
  });

  it('v0_32 converts fetch headers and download failures', () => {
    expect(headerRecord({ Authorization: 'Bearer t' })).toEqual({ Authorization: 'Bearer t' });
    expect(headerRecord([['a', '1']])).toEqual({ a: '1' });
    expect(downloadFailure(downloadStatusError(401))).toEqual({ kind: 'unauthorized' });
  });

  it('v0_32 reports a route change once', () => {
    const route = { kind: 'direct', addr: '192.168.1.9:7414', rttMs: 5 };
    const first = routeTrace('', ID, route);
    expect(first.line).toContain('direct');
    expect(routeTrace(first.key, ID, route).line).toBeNull();
  });
});
