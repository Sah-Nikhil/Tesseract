import {
  downloadStatusError,
  headerRecord,
  identityAction,
  irohBase,
  irohPeerOf,
  IrohUnavailableError,
  isIrohBase,
  pathOnBase,
  routeIsCleartext,
  routeTrace,
  transportFor,
} from './iroh-route';
import { downloadFailure } from './attachment-transfer';
import { isDesktopUnreachable } from './reachability';

const ID = 'r5mn4yvyw2dnhnj3o2kbx3tvchn2gvd6mkeyhm3pfqxmftdcl3za';
const withIroh = { irohId: ID, irohAddrs: ['https://euw1-1.relay.n0.iroh.link./', '192.168.1.9:51234'] };

describe('v0_32 transportFor', () => {
  it('v0_32 dials iroh whenever the pairing has an id and the real module is in the build', () => {
    expect(transportFor(true, true, withIroh)).toEqual({ kind: 'iroh', peer: { id: ID, addrs: withIroh.irohAddrs } });
    // The real module is compiled only with EXPO_PUBLIC_IROH_PROTO=1, so it counts as on
    // even if the bundle was made without the variable.
    expect(transportFor(false, true, withIroh)).toEqual({ kind: 'iroh', peer: { id: ID, addrs: withIroh.irohAddrs } });
  });

  // Review finding 1: the bundle's switch on, the stub module in the APK, an iroh
  // pairing. Must refuse, never fall through to Tailscale or the cleartext LAN.
  it('v0_32 fails closed when the prototype is on but its native half is missing', () => {
    const t = transportFor(true, false, withIroh);
    expect(t.kind).toBe('unavailable');
    expect(t.kind === 'unavailable' && t.reason).toMatch(/nothing was sent/);
  });

  it('v0_32 keeps TCP for a non-iroh pairing in any build, and for a normal build', () => {
    // A deliberately non-iroh test pairing in a prototype build.
    expect(transportFor(true, true, { irohId: undefined })).toEqual({ kind: 'tcp' });
    expect(transportFor(true, false, { irohId: '  ' })).toEqual({ kind: 'tcp' });
    expect(transportFor(true, true, null)).toEqual({ kind: 'tcp' });
    // Release: both halves off. An iroh QR from a prototype desktop still pairs over TCP.
    expect(transportFor(false, false, withIroh)).toEqual({ kind: 'tcp' });
  });

  it('v0_32 an unavailable transport ends a sync run like an unreachable desktop', () => {
    const e = new IrohUnavailableError();
    expect(isDesktopUnreachable(e)).toBe(true);
    expect(e.message).toMatch(/EXPO_PUBLIC_IROH_PROTO=1/);
  });

  it('v0_32 treats a blank id as no id and drops junk address hints', () => {
    expect(irohPeerOf({ irohId: '  ' })).toBeNull();
    expect(irohPeerOf({ irohId: ` ${ID} `, irohAddrs: ['', '10.0.0.2:1', 7 as unknown as string] })).toEqual({
      id: ID,
      addrs: ['10.0.0.2:1'],
    });
    expect(irohPeerOf({ irohId: ID })).toEqual({ id: ID, addrs: [] });
  });
});

describe('v0_32 identityAction', () => {
  // Review finding 5: a missing key is minted only while a pairing is being claimed.
  it('v0_32 mints a key only for a pairing claim, and calls a missing one lost otherwise', () => {
    expect(identityAction('ab'.repeat(32), false)).toBe('use');
    expect(identityAction('ab'.repeat(32), true)).toBe('use');
    expect(identityAction(null, true)).toBe('mint');
    expect(identityAction(null, false)).toBe('lost');
    expect(identityAction('  ', false)).toBe('lost');
  });
});

describe('v0_32 iroh bases', () => {
  it('v0_32 tells an iroh route from a TCP one', () => {
    const base = irohBase({ id: ID, addrs: [] });
    expect(isIrohBase(base)).toBe(true);
    expect(isIrohBase('http://100.64.1.2:7414')).toBe(false);
  });

  it('v0_32 finds the path of a transfer URL built on the base', () => {
    const base = irohBase({ id: ID, addrs: [] });
    expect(pathOnBase(`${base}/attachments/a%20b?objectId=o1`, base)).toBe('/attachments/a%20b?objectId=o1');
    expect(pathOnBase('http://other/attachments/x', base)).toBeNull();
    expect(pathOnBase(`${base}attachments`, base)).toBeNull();
  });

  // D6's gate refuses Search on a cleartext route. Over iroh the bytes are encrypted to
  // the desktop's key, so the desktop's LAN-fallback switch must not refuse it there.
  it('v0_32 never calls an iroh route cleartext, and leaves TCP alone', () => {
    expect(routeIsCleartext(irohBase({ id: ID, addrs: [] }), true)).toBe(false);
    expect(routeIsCleartext('http://192.168.1.9:7414', true)).toBe(true);
    expect(routeIsCleartext('http://100.64.1.2:7414', false)).toBe(false);
  });
});

describe('v0_32 headerRecord', () => {
  it('v0_32 reads all three shapes fetch accepts', () => {
    expect(headerRecord({ Authorization: 'Bearer t', 'Content-Type': 'application/json' })).toEqual({
      Authorization: 'Bearer t',
      'Content-Type': 'application/json',
    });
    expect(headerRecord([['a', '1'], ['b', '2']])).toEqual({ a: '1', b: '2' });
    const map = new Map([['x-one', '1']]);
    expect(headerRecord({ forEach: (cb: (v: string, k: string) => void) => map.forEach(cb) })).toEqual({ 'x-one': '1' });
    expect(headerRecord(undefined)).toEqual({});
  });
});

describe('v0_32 downloadStatusError', () => {
  // The iroh download must fail the way expo-file-system's does, or a 401 over iroh
  // would read as "no answer" and never reach the walk that unpairs a revoked phone.
  it('v0_32 is read by downloadFailure exactly like the native download', () => {
    expect(downloadFailure(downloadStatusError(401))).toEqual({ kind: 'unauthorized' });
    expect(downloadFailure(downloadStatusError(404))).toEqual({ kind: 'error', status: 404 });
  });
});

describe('v0_32 routeTrace', () => {
  const url = 'https://euc1-1.relay.n0.iroh.link./';
  const lan = '192.168.1.4:57078';
  const mixed = (direct: number, relay: number, seq: number) => ({
    kind: 'mixed',
    addr: lan,
    rttMs: 7.4,
    label: `mixed (direct candidates [${lan}] ${direct} B, relay ${url} ${relay} B)`,
    seq,
  });

  // A8 reads these lines as the route changes: byte counts moving under a stable kind and
  // candidate set are not a change, or every mixed exchange would print one.
  it('v0_32 says nothing while only the byte counts change', () => {
    const first = routeTrace('', ID, mixed(600, 400, 1));
    expect(first.line).toBe(`iroh: to ${ID.slice(0, 10)}… now mixed (direct candidates [${lan}] 600 B, relay ${url} 400 B) (rtt 7 ms, #1)`);
    const again = routeTrace(first.key, ID, mixed(9_000, 1_200, 2));
    expect(again).toEqual({ key: first.key, line: null });
  });

  it('v0_32 prints one line when the kind or the candidate set changes', () => {
    const start = routeTrace('', ID, mixed(600, 400, 1)).key;
    const direct = { kind: 'direct', addr: lan, rttMs: 5, label: `direct candidates [${lan}]`, seq: 3 };
    const toDirect = routeTrace(start, ID, direct);
    expect(toDirect.line).toBe(`iroh: to ${ID.slice(0, 10)}… now direct candidates [${lan}] (rtt 5 ms, #3)`);
    expect(routeTrace(toDirect.key, ID, { ...direct, seq: 4 }).line).toBeNull();

    const both = `100.102.140.112:57078,${lan}`;
    const wider = routeTrace(toDirect.key, ID, { ...direct, addr: both, label: `direct candidates [${both}]`, seq: 5 });
    expect(wider.line).toContain(`now direct candidates [${both}]`);
    expect(routeTrace(wider.key, ID, { kind: 'relay', addr: url, rttMs: null, label: `relay ${url}`, seq: 6 }).line).toBe(
      `iroh: to ${ID.slice(0, 10)}… now relay ${url} (rtt ?, #6)`,
    );
  });

  it('v0_32 falls back to kind and address from an older native library', () => {
    const old = { kind: 'direct', addr: lan, rttMs: 9.6 };
    const first = routeTrace('', ID, old);
    expect(first.line).toBe(`iroh: to ${ID.slice(0, 10)}… now direct ${lan} (rtt 10 ms)`);
    expect(routeTrace(first.key, ID, old).line).toBeNull();
    expect(routeTrace('', ID, { kind: 'unknown', addr: null, rttMs: null }).line).toBe(
      `iroh: to ${ID.slice(0, 10)}… now unknown - (rtt ?)`,
    );
  });
});
