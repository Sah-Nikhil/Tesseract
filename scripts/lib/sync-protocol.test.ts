// v0.37.1 round 10 (ADR-0059) — the sync protocol is written twice, and both halves must agree.
//
// `apps/desktop/src-tauri/src/server/compat.rs` refuses a phone on another protocol;
// `packages/shared/src/sync-protocol.ts` makes the phone pause on a desktop on another one. A
// number raised on one side alone would leave the two refusing each other with no error that
// says why; an open route listed on one side alone would let an older peer through one gate.
// Read both files off disk and compare, and check the phone sends its protocol on every request.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  OPEN_ROUTES,
  SYNC_PROTOCOL,
  SYNC_PROTOCOL_HEADER,
  SYNC_PROTOCOL_REFUSED,
  SYNC_PROTOCOL_REFUSED_STATUS,
} from '../../packages/shared/src/sync-protocol';

const ROOT = join(import.meta.dir, '..', '..');
const rust = readFileSync(join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'server', 'compat.rs'), 'utf8');
const mobileSrc = join(ROOT, 'apps', 'mobile', 'src');

function rustConst(name: string): string {
  const m = rust.match(new RegExp(`const ${name}: (?:u32|&str) = "?([^";]+)"?;`));
  if (!m) throw new Error(`${name} not found in compat.rs`);
  return m[1] ?? '';
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('v0_37_1 round 10 sync protocol parity', () => {
  test('v0_37_1 the protocol, header and refusal are the same on both sides', () => {
    expect(Number(rustConst('SYNC_PROTOCOL'))).toBe(SYNC_PROTOCOL);
    expect(rustConst('SYNC_PROTOCOL_HEADER')).toBe(SYNC_PROTOCOL_HEADER);
    expect(rustConst('SYNC_PROTOCOL_REFUSED')).toBe(SYNC_PROTOCOL_REFUSED);
    expect(SYNC_PROTOCOL_REFUSED_STATUS).toBe(426);
    const server = readFileSync(join(ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'server', 'mod.rs'), 'utf8');
    expect(server).toContain('(StatusCode::UPGRADE_REQUIRED, axum::Json(self.body))');
    expect(server).toContain('Err(GateRefusal { body: compat::refusal_body(peer), recorded })');
  });

  test('v0_37_1 the routes open to any protocol are the same on both sides', () => {
    const body = rust.slice(rust.indexOf('pub(crate) fn open_to_any_protocol'));
    const block = body.slice(0, body.indexOf('\n}\n'));
    const routes = [...block.matchAll(/\("([A-Z]+)", "([^"]+)"\)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(routes.sort()).toEqual([...OPEN_ROUTES].sort());
  });

  test('v0_37_1 every phone request is built with the protocol header', () => {
    // `authHeaders` is the one place a request's token goes in; it adds the protocol. A request
    // that builds its own `Authorization` would reach the desktop as an older phone.
    const offenders = walk(mobileSrc)
      .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p))
      .filter((p) => !p.endsWith(join('lib', 'sync-compat.ts')))
      .filter((p) => /Authorization:\s*`Bearer/.test(readFileSync(p, 'utf8')))
      .map((p) => relative(ROOT, p));
    expect(offenders).toEqual([]);
  });

  test('v0_37_1 a sync run checks the protocol before it pushes anything', () => {
    const sync = readFileSync(join(mobileSrc, 'api', 'sync.ts'), 'utf8');
    const inner = sync.slice(sync.indexOf('async function runSyncInner'));
    // Round 12: bound to the run's pairing (`syncCompatibilityNow(run.generation)`); v0.37.2 round 4:
    // and to the run itself.
    const check = inner.indexOf('await syncCompatibilityNow(run.generation, run.owner)');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(inner.indexOf('listPendingPush(db)'));
    const client = readFileSync(join(mobileSrc, 'api', 'client.ts'), 'utf8');
    const request = client.slice(client.indexOf('async function request<T>'));
    expect(request.indexOf('await gateOrThrow(method, path, route)')).toBeGreaterThan(0);
    expect(request.indexOf('await gateOrThrow(method, path, route)')).toBeLessThan(request.indexOf('await fetch('));
    // Round 12 (review of round 11, finding 6): a write reads the route's protocol again first.
    expect(request.indexOf('await refreshCompat(route, owner)')).toBeGreaterThan(0);
    expect(request.indexOf('await refreshCompat(route, owner)')).toBeLessThan(request.indexOf('await gateOrThrow(method, path, route)'));
    const upload = client.slice(client.indexOf('async function uploadAttachment('));
    expect(upload.indexOf('await refreshCompat(route, owner)')).toBeGreaterThan(0);
    expect(upload.indexOf('await refreshCompat(route, owner)')).toBeLessThan(upload.indexOf('await file.upload('));
  });

  // Review of round 10, finding 1: a late `/health` answer reopened the gate. The pure rule is
  // `acceptCompat` (jest); this pins the wiring jest cannot load.
  test('v0_37_1 only an answer about the route in use, and not older than what is known, moves the gate', () => {
    const client = readFileSync(join(mobileSrc, 'api', 'client.ts'), 'utf8');
    const fn = (name: string) => {
      const at = client.indexOf(`function ${name}(`);
      expect(at).toBeGreaterThan(-1);
      const next = client.indexOf('\nfunction ', at + 1);
      const nextAsync = client.indexOf('\nasync function ', at + 1);
      const nextExport = client.indexOf('\nexport ', at + 1);
      const ends = [next, nextAsync, nextExport].filter((i) => i > 0);
      return client.slice(at, Math.min(...ends));
    };
    // The probe reads and returns; it adopts nothing (no compatibility, no setting, no capability).
    const probe = fn('probeHealth');
    for (const adopt of ['boundCompat =', 'syncTranscriptionMode(', 'syncPartialAcceptAfter(', 'syncHindiScript(', 'partialMarkKnown =']) {
      expect(probe).not.toContain(adopt);
    }
    expect(probe.indexOf('nextSendOrder()')).toBeLessThan(probe.indexOf('await fetch('));
    // The binding changes in three places only, each through `acceptCompat` (round 12: the
    // write-time check, `refreshCompat`). Round 11 (review finding 2): plus one reset to nothing
    // (fails closed), when a previous pairing's route is dropped in `resolveBaseUrl`.
    const writes = client.split('\n').filter((l) => /boundCompat\s*=[^=]/.test(l) && !/let boundCompat/.test(l));
    const resets = writes.filter((l) => /boundCompat = null;/.test(l));
    expect(writes.length - resets.length).toBe(3);
    expect(resets.length).toBe(1);
    expect(fn('resolveBaseUrl')).toContain('boundCompat = null;');
    for (const name of ['adoptProbe', 'pauseOnRefusal', 'refreshCompat']) {
      const body = fn(name);
      expect(body.indexOf('acceptCompat(')).toBeGreaterThan(-1);
      expect(body.indexOf('acceptCompat(')).toBeLessThan(body.indexOf('boundCompat = next'));
    }
    // Settings are adopted only after the answer is believed, and only on the same protocol.
    const adopt = fn('adoptProbe');
    expect(adopt.indexOf('if (!next)')).toBeLessThan(adopt.indexOf('syncTranscriptionMode('));
    expect(adopt).toContain('if (a.body && a.compat.ok && !route.localVaultMismatch)');
    // A route check believes its answer only while that route is still the one in use.
    const check = client.slice(client.indexOf('export async function checkCachedRoute'));
    // Round 11: and while the pairing that found it is still the stored one.
    const guard = 'if (cached !== route || !isCurrentPairing(route.generation)) return;';
    expect(check.indexOf(guard)).toBeGreaterThan(-1);
    expect(check.indexOf(guard)).toBeLessThan(check.indexOf('adoptProbe(next, probe, owner)'));
  });
});
