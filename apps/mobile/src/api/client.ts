import Zeroconf from 'react-native-zeroconf';
import type {
  AddTagRequest,
  Attachment,
  Collection,
  HealthResponse,
  IncomingObject,
  Insight,
  ObjectsPage,
  PairRequest,
  PairResponse,
  PatchRequest,
  Relationship,
  RelationshipList,
  Tag,
  TesseractObject,
  Tombstone,
} from '@tesseract/shared';

import { clearPairing, loadPairing, updateLanAddr } from '@/lib/pairing-store';
import { classifyProbe, isTerminalAuthFailure, type ProbeResult } from '@/lib/pairing-payload';

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    super(`API error ${status}`);
  }
}

/** D8: a stale `PATCH` comes back 409 with the current row — callers branch on this. */
export class ConflictError extends ApiError {
  constructor(public current: TesseractObject) {
    super(409, current);
  }
}

/**
 * v0.21 D13 (ADR-0032): this device's token is no longer live — revoked on the
 * desktop, or minted before v0.21 and dropped by the upgrade.
 *
 * Distinct from a plain `ApiError` because it is the one API failure that is not
 * transient and cannot be retried into working: the fix is to pair again. `request`
 * clears the stored pairing when it sees one, which routes the app to `/pairing`.
 */
export class UnauthorizedError extends ApiError {
  constructor(body: unknown) {
    super(401, body);
  }
}

/**
 * Reachability of one address. Three outcomes, not two — and that is the point.
 *
 * Until v0.21 this returned `false` for any non-ok response, so a phone whose token
 * had been revoked looked exactly like a laptop that was switched off: every probe
 * "failed", `resolveBaseUrl` exhausted Tailscale, LAN and mDNS, and the user was told
 * **"desktop unreachable"** — sending them to debug a network that was working fine.
 * A 401 means we found the desktop and it doesn't know us.
 */
async function probeHealth(
  addr: string,
  port: number,
  token: string,
  timeoutMs = 3000,
): Promise<ProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${addr}:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    // The classification is in `lib/pairing-payload` so it can be unit-tested — this
    // file imports react-native-zeroconf and can't be reached from jest.
    return classifyProbe(res.status);
  } catch {
    // No answer at all: no route, wrong address, desktop asleep, or our own timeout.
    return 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}

/** D5: mDNS rediscovery by `vaultId` — the LAN-IP-changed fallback. 5s scan window. */
function rediscoverViaZeroconf(vaultId: string): Promise<string | null> {
  return new Promise((resolve) => {
    const z = new Zeroconf();
    let done = false;
    const finish = (addr: string | null) => {
      if (done) return;
      done = true;
      z.stop();
      z.removeAllListeners();
      resolve(addr);
    };
    const timer = setTimeout(() => finish(null), 5000);
    z.on('resolved', (service) => {
      if (service.txt?.vaultId === vaultId && service.addresses.length > 0) {
        clearTimeout(timer);
        finish(service.addresses[0]);
      }
    });
    // Desktop advertises `_tesseract._tcp.local.` (pairing::start_mdns) — the
    // library's `scan` takes the bare type, no leading underscore (README convention).
    z.scan('tesseract', 'tcp', 'local.');
  });
}

/** Cached for the session (D5) — re-resolved on the next `resolveBaseUrl` call after
 * a request failure clears it (see `request`'s catch branch). */
let cached: { base: string; token: string } | null = null;

async function resolveBaseUrl(): Promise<{ base: string; token: string }> {
  if (cached) return cached;
  const pairing = await loadPairing();
  if (!pairing) throw new Error('not paired');

  // v0.21 D13: a 401 from ANY transport is conclusive and must stop the walk. The
  // desktop was found; it rejected us. Continuing to the next address would spend
  // three timeouts to reach the same answer and then report the wrong one.
  const attempts: (string | null)[] = [pairing.tsAddr, pairing.lanAddr];
  for (const addr of attempts) {
    if (!addr) continue;
    const result = await probeHealth(addr, pairing.port, pairing.token);
    if (result === 'unauthorized') return unpaired();
    if (result === 'ok') {
      cached = { base: `http://${addr}:${pairing.port}`, token: pairing.token };
      return cached;
    }
  }

  const rediscovered = await rediscoverViaZeroconf(pairing.vaultId);
  if (rediscovered) {
    const result = await probeHealth(rediscovered, pairing.port, pairing.token);
    if (result === 'unauthorized') return unpaired();
    if (result === 'ok') {
      await updateLanAddr(rediscovered);
      cached = { base: `http://${rediscovered}:${pairing.port}`, token: pairing.token };
      return cached;
    }
  }
  throw new Error('desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)');
}

/**
 * Drop this device's stored pairing and tell the app. Never returns — it throws, so
 * a caller can `return unpaired()` at a point where a value was expected.
 *
 * Idempotent on purpose: several in-flight requests can 401 at once (a sync run is a
 * page of objects, a page of tombstones and an attachment fetch), and each will land
 * here. `clearPairing` deleting an already-deleted key is a no-op, and the extra
 * store notification just re-renders a gate that is already redirecting.
 */
function unpaired(): never {
  cached = null;
  void clearPairing();
  throw new UnauthorizedError('this device is no longer paired with the desktop');
}

async function request<T>(
  path: string,
  init?: { method?: string; body?: unknown; rawBody?: Uint8Array | ArrayBuffer; contentType?: string },
): Promise<T> {
  const { base, token } = await resolveBaseUrl();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let body: BodyInit | undefined;
  if (init?.rawBody !== undefined) {
    headers['Content-Type'] = init.contentType ?? 'application/octet-stream';
    body = init.rawBody as BodyInit;
  } else if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { method: init?.method ?? 'GET', headers, body });
  } catch (e) {
    cached = null; // force re-resolution (transport may have changed) on the next call
    throw e;
  }

  // v0.21 D13: the token this device holds is dead. Not retryable, so don't leave it
  // to a caller's error branch — clear the pairing and let `PairingGate` take over.
  if (isTerminalAuthFailure(res.status)) {
    unpaired();
  }
  if (res.status === 409) {
    const current = (await res.json()) as TesseractObject;
    throw new ConflictError(current);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(res.status, text);
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T;
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.arrayBuffer()) as unknown as T;
}

/**
 * v0.21 (ADR-0032): claim a Pairing Code and wait for the desktop to approve.
 *
 * Outside `request` deliberately — it is the one unauthenticated call, it targets an
 * address that isn't stored yet (there is no pairing to resolve a base URL from), and
 * it is the only call in the app that legitimately takes a minute and a half.
 *
 * **The response is slow because a human is deciding.** The timeout below is set past
 * the desktop's own 90s cap so the server's answer always wins the race — an abort
 * here would leave the user watching a phone that gave up while their laptop still
 * had the dialog open.
 */
export async function pairWithDesktop(
  addr: string,
  port: number,
  body: PairRequest,
): Promise<PairResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100_000);
  try {
    const res = await fetch(`http://${addr}:${port}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ApiError(res.status, text);
    }
    return (await res.json()) as PairResponse;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  health: () => request<HealthResponse>('/health'),

  // v0.20.2 (ADR-0028): `sinceId` is the composite cursor's tiebreaker — omitted on
  // the first page of a run, then echoed from the previous page's `nextCursorId`.
  listObjectsSince: (since: number, sinceId = '', limit = 500) =>
    request<ObjectsPage>(
      `/objects?since=${since}&sinceId=${encodeURIComponent(sinceId)}&limit=${limit}`,
    ),
  pushObject: (obj: IncomingObject) => request<TesseractObject>('/objects', { method: 'POST', body: obj }),
  patchObject: (id: string, patch: PatchRequest) =>
    request<TesseractObject>(`/objects/${id}`, { method: 'PATCH', body: patch }),

  listCollections: () => request<Collection[]>('/collections'),

  listInsights: () => request<Insight[]>('/insights?status=pending'),

  listTombstonesSince: (since: number) => request<Tombstone[]>(`/tombstones?since=${since}`),

  listAttachments: (objectId: string) => request<Attachment[]>(`/objects/${objectId}/attachments`),
  getAttachment: (id: string) => request<ArrayBuffer>(`/attachments/${id}`),
  putAttachment: (id: string, objectId: string, bytes: Uint8Array, mimeType: string) =>
    request<Attachment>(`/attachments/${id}?objectId=${objectId}`, {
      method: 'PUT',
      rawBody: bytes,
      contentType: mimeType,
    }),

  runSync: () => request<unknown>('/sync/run', { method: 'POST' }),

  // v0.11 D11 amendment (never in v0.10's original contract — see
  // KNOWN_ISSUES.md §v0.10/§v0.11).
  listTags: () => request<Tag[]>('/tags'),
  listObjectTags: (objectId: string) => request<Tag[]>(`/objects/${objectId}/tags`),
  addTag: (objectId: string, name: string) =>
    request<Tag>(`/objects/${objectId}/tags`, { method: 'POST', body: { name } satisfies AddTagRequest }),
  removeTag: (objectId: string, tagId: string) =>
    request<void>(`/objects/${objectId}/tags/${tagId}`, { method: 'DELETE' }),
  listRelationships: (objectId: string) => request<RelationshipList>(`/objects/${objectId}/relationships`),
};

export type { Relationship };
