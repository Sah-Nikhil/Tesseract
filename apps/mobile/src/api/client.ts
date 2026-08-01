import Zeroconf from 'react-native-zeroconf';
import type {
  AddTagRequest,
  Attachment,
  Collection,
  HealthResponse,
  IncomingObject,
  Insight,
  ObjectsPage,
  PatchRequest,
  Relationship,
  RelationshipList,
  Tag,
  TesseractObject,
  Tombstone,
} from '@tesseract/shared';

import { loadPairing, updateLanAddr } from '@/lib/pairing-store';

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

async function probeHealth(addr: string, port: number, token: string, timeoutMs = 3000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${addr}:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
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

  if (pairing.tsAddr && (await probeHealth(pairing.tsAddr, pairing.port, pairing.token))) {
    cached = { base: `http://${pairing.tsAddr}:${pairing.port}`, token: pairing.token };
    return cached;
  }
  if (pairing.lanAddr && (await probeHealth(pairing.lanAddr, pairing.port, pairing.token))) {
    cached = { base: `http://${pairing.lanAddr}:${pairing.port}`, token: pairing.token };
    return cached;
  }
  const rediscovered = await rediscoverViaZeroconf(pairing.vaultId);
  if (rediscovered) {
    await updateLanAddr(rediscovered);
    cached = { base: `http://${rediscovered}:${pairing.port}`, token: pairing.token };
    return cached;
  }
  throw new Error('desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)');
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
