import { File, UploadType, type UploadResult } from 'expo-file-system';
import Zeroconf, { type ZeroconfService } from 'react-native-zeroconf';
import type {
  AddTagRequest,
  Attachment,
  Collection,
  DeviceCommandsResponse,
  HealthResponse,
  IncomingObject,
  Insight,
  ObjectsPage,
  ObjectVersionResponse,
  ObjectVersionRestoreRequest,
  ObjectVersionRestoreResponse,
  ObjectVersionsResponse,
  ObjectVersionSummary,
  PairRequest,
  PairResponse,
  PatchRequest,
  Relationship,
  RelationshipList,
  RemoteSearchResponse,
  SyncReportRequest,
  Tag,
  TesseractObject,
  Tombstone,
  TranscriptionMode,
  TranscriptionModeRequest,
  TranscriptionModeResponse,
} from '@tesseract/shared';
import {
  objectVersionPath,
  objectVersionRestorePath,
  objectVersionsPath,
  RESTARTED_HEADER,
  SEARCH_PATH,
  TRANSCRIPTION_MODE_PATH,
  VAULT_ID_HEADER,
} from '@tesseract/shared';
import { retryAfterRestart } from '../lib/restart-retry';
import {
  historyFailureForStatus,
  historyGate,
  loadHistory,
  parseVersion,
  parseVersionList,
  type HistoryFailure,
  type HistoryOutcome,
} from '../lib/note-history';
import { parseRestoredObject, type RestoreCallResult } from '../lib/note-restore';

import {
  attachmentDownloadRequest,
  attachmentUploadRequest,
  downloadFailure,
  uploadOutcome,
} from '@/lib/attachment-transfer';
import {
  clearPairing,
  loadPairing,
  updateDesktopName,
  updateLanAddr,
  updateVaultId,
} from '@/lib/pairing-store';
import {
  afterRouteCheck,
  createRecoveryEdge,
  createSharedWalk,
  DesktopUnreachableError,
  pairingKey,
  PAGE_TIMEOUT_MS,
  requestTimeoutMs,
  ROUTE_CHECK_TIMEOUT_MS,
  stillUnreachable,
  type UnreachableMark,
} from '@/lib/reachability';
import {
  classifyProbe,
  isTerminalAuthFailure,
  refusedByAnotherVault,
  type ProbeResult,
} from '@/lib/pairing-payload';
import { parseTranscriptionMode, type SendOutcome } from '@/lib/transcription-mode';
import { transcriptionModeStore } from '@/lib/transcription-mode-store';
import { followVaultIdChange } from '@/db/vault-switch';

import { msSince, syncTrace } from './sync-trace';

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
  base: string,
  token: string,
  pairedVaultId: string,
  timeoutMs = 3000,
): Promise<{ result: ProbeResult; lanFallbackEnabled: boolean; vaultId: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // v0.31.11: taken before the request, so an answer that was already on its way when
  // the user changed the mode here is recognised as older than that change.
  const modeEpoch = transcriptionModeStore.epoch();
  try {
    const res = await fetch(`${base}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    // The classification is in `lib/pairing-payload` so it can be unit-tested — this
    // file imports react-native-zeroconf and can't be reached from jest.
    let result = classifyProbe(res.status);
    // v0.30.2: a 401 from some *other* Vault is not our revocation. Treat that
    // address as not-ours-right-now and keep the credential; the Vault that issued
    // it may be back on the next attempt.
    if (
      result === 'unauthorized' &&
      refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), pairedVaultId)
    ) {
      result = 'unreachable';
    }
    if (result !== 'ok') return { result, lanFallbackEnabled: true, vaultId: pairedVaultId };
    // v0.25 D6: read the transport's privacy state on the probe we are already making,
    // so a later remote search can be refused **before** the query is composed. A
    // separate round trip at search time would be the same answer, later, on the slow
    // path the user is waiting on.
    const body = await readHealthBody(res);
    // v0.30.2: our token was accepted, so this is the Vault we paired with even if
    // its id was re-minted since. Adopt the new id, so a later genuine revocation is
    // not mistaken for "another Vault answered".
    const vaultId = body?.vaultId || pairedVaultId;
    if (vaultId !== pairedVaultId) {
      await updateVaultId(vaultId);
      // v0.31.15: the phone's notes belong to the same Vault under its new id.
      await followVaultIdChange(pairedVaultId, vaultId).catch(() => {});
    }
    // v0.30.3: a phone paired before the desktop sent its name learns it here.
    if (body?.desktopName) await updateDesktopName(body.desktopName);
    // v0.31.11 (ADR-0050): the desktop's transcription mode rides the same answer.
    // Not awaited: the probe's caller is a request someone is waiting on. A body that
    // did not parse says nothing about the mode, so nothing is adopted from it.
    if (body) syncTranscriptionMode(base, token, body, modeEpoch);
    return { result, lanFallbackEnabled: body?.lanFallbackEnabled !== false, vaultId };
  } catch {
    // No answer at all: no route, wrong address, desktop asleep, or our own timeout.
    // Fail closed on the privacy flag — see `readHealthBody`.
    return { result: 'unreachable', lanFallbackEnabled: true, vaultId: pairedVaultId };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `/health` body, or `null` if it does not parse. v0.25 D6 reads
 * `lanFallbackEnabled` from it: is the desktop still reachable over the cleartext
 * local-network fallback?
 *
 * **Every unknown answers `true`**, which means "refuse remote search": a desktop older
 * than v0.25 doesn't send the field, a body that fails to parse tells us nothing, and a
 * probe that never got a response tells us less. A privacy gate has to fail closed —
 * reading "I don't know" as "encrypted" would open the gate silently on exactly the
 * builds and conditions that cannot answer the question.
 */
async function readHealthBody(res: Response): Promise<HealthResponse | null> {
  // `null` makes `lanFallbackEnabled !== false` true above — the fail-closed reading.
  try {
    return (await res.json()) as HealthResponse;
  } catch {
    return null;
  }
}

/**
 * v0.31.11 (ADR-0050): adopt the desktop's transcription mode, or send this phone's
 * pending change to it. The rules are `lib/transcription-mode.ts`. Never throws and is
 * never awaited by a probe.
 */
function syncTranscriptionMode(base: string, token: string, body: HealthResponse, epoch: number): void {
  void transcriptionModeStore
    // v0.31.22: the desktop's mode and when it was chosen, so `reconcile` can order it
    // against a change this phone is holding.
    .learn(body.transcriptionMode, epoch, body.transcriptionModeChangedAt)
    .then((send) => (send === null ? undefined : sendPendingTranscriptionMode(base, token)))
    .catch(() => {});
}

let modeSendInFlight: Promise<void> | null = null;

/**
 * `PUT` the pending mode to the address a probe just answered on. One send at a time:
 * a second caller joins the first. If the user changed the mode again while a send was
 * out, the newer one goes next; a failure leaves the change pending for the next probe.
 *
 * A plain `fetch`, not `request`: this runs from inside a probe, before the route is
 * cached, and `request` would start another walk to find one. It is also best effort,
 * so a failure here must not drop the cached route or unpair the phone; the next real
 * request finds either problem by itself.
 */
function sendPendingTranscriptionMode(base: string, token: string): Promise<void> {
  modeSendInFlight ??= (async () => {
    for (;;) {
      const { mode, pending } = transcriptionModeStore.get();
      if (!pending) return;
      const outcome = await putTranscriptionMode(base, token, mode, transcriptionModeStore.get().changedAt);
      transcriptionModeStore.sent(mode, outcome);
      if (!outcome.ok) return;
    }
  })().finally(() => {
    modeSendInFlight = null;
  });
  return modeSendInFlight;
}

/**
 * Send the mode, and report what the desktop kept. Never throws. The default request
 * limit (10 s).
 *
 * v0.31.22: the request carries when the user chose it here and the answer carries the
 * value that won, so a change this phone made before a newer desktop one is replaced
 * rather than re-sent on every probe. A desktop older than v0.31.22 answers 204 with no
 * body, which reads as "took it" exactly as before.
 */
async function putTranscriptionMode(
  base: string,
  token: string,
  mode: TranscriptionMode,
  changedAt: number,
): Promise<SendOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs() ?? 0);
  try {
    const res = await fetch(`${base}${TRANSCRIPTION_MODE_PATH}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, changedAt } satisfies TranscriptionModeRequest),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false };
    return { ok: true, stored: await storedMode(res) };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** The answer's `{ mode, changedAt }`, or undefined for a 204 (a desktop older than
 *  v0.31.22) or a body that does not parse. Undefined means "took what we sent". */
async function storedMode(res: Response): Promise<{ mode: TranscriptionMode; changedAt: number } | undefined> {
  try {
    const body = (await res.json()) as TranscriptionModeResponse;
    if (typeof body?.changedAt !== 'number') return undefined;
    return { mode: parseTranscriptionMode(body.mode), changedAt: body.changedAt };
  } catch {
    return undefined;
  }
}

/**
 * v0.31.11: the user changed the transcription mode on this phone (Settings). The
 * store already applies and keeps it; this tells the desktop now rather than at the
 * next probe. Never throws: with no desktop in reach the change stays pending, and the
 * probe that next finds the desktop sends it.
 */
export async function pushTranscriptionMode(): Promise<void> {
  try {
    const { base, token } = await resolveBaseUrl();
    await sendPendingTranscriptionMode(base, token);
  } catch {
    // Not paired, unreachable, or unpaired by the walk: all of them leave it pending.
  }
}

/**
 * v0.31.14: one `Zeroconf` for the app. Its native side is one object anyway, and every
 * `new Zeroconf()` adds 7 `DeviceEventEmitter` listeners that `removeAllListeners`
 * never removes (that only clears the instance's own events): one walk per request,
 * all day, piled them up. The `error` listener keeps a native error event from
 * becoming an unhandled `'error'` emit.
 */
let zeroconf: Zeroconf | null = null;
function getZeroconf(): Zeroconf {
  if (!zeroconf) {
    zeroconf = new Zeroconf();
    zeroconf.on('error', () => {});
  }
  return zeroconf;
}

/** D5: mDNS rediscovery by `vaultId` — the LAN-IP-changed fallback. 5s scan window.
 *  Only ever one at a time: it runs inside the walk, and walks are shared (v0.31.14). */
function rediscoverViaZeroconf(vaultId: string): Promise<string | null> {
  return new Promise((resolve) => {
    const z = getZeroconf();
    let done = false;
    const onResolved = (service: ZeroconfService) => {
      if (service.txt?.vaultId === vaultId && service.addresses.length > 0) {
        finish(service.addresses[0] ?? null);
      }
    };
    const timer = setTimeout(() => finish(null), 5000);
    function finish(addr: string | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      z.removeListener('resolved', onResolved);
      // Never let the native side keep this promise from settling.
      try {
        z.stop();
      } catch {
        // the scan is over either way
      }
      resolve(addr);
    }
    z.on('resolved', onResolved);
    try {
      // Desktop advertises `_tesseract._tcp.local.` (pairing::start_mdns) — the
      // library's `scan` takes the bare type, no leading underscore (README convention).
      z.scan('tesseract', 'tcp', 'local.');
    } catch {
      finish(null);
    }
  });
}

/** Cached for the session (D5) — re-resolved on the next `resolveBaseUrl` call after
 * a request failure clears it (see `request`'s catch branch).
 *
 * v0.25: carries `lanFallbackEnabled` from the same `/health` probe that established the
 * connection, so D6's refusal costs no extra round trip. It is re-read whenever the
 * cache is dropped, which is every transport change — so flipping the switch on the
 * desktop takes effect on the phone's next resolution rather than on a restart. */
interface Route {
  base: string;
  token: string;
  vaultId: string;
  lanFallbackEnabled: boolean;
}
let cached: Route | null = null;

async function resolveBaseUrl(): Promise<{
  base: string;
  token: string;
  vaultId: string;
  lanFallbackEnabled: boolean;
}> {
  if (cached) return cached;
  const pairing = await loadPairing();
  if (!pairing) throw new Error('not paired');
  // v0.31.1: a walk that just failed is believed for a few seconds (`lib/reachability.ts`),
  // or every request in an offline sync run walks again: ~90 s of "Syncing…" per run.
  const key = pairingKey(pairing);
  if (stillUnreachable(unreachable, key, Date.now())) throw new DesktopUnreachableError();
  // v0.31.14: a request arriving during a walk waits for it instead of starting its own.
  return sharedWalk(key, () => walkTransports(pairing, key));
}

type StoredPairing = NonNullable<Awaited<ReturnType<typeof loadPairing>>>;

const sharedWalk = createSharedWalk<Route>();

async function walkTransports(pairing: StoredPairing, key: string): Promise<Route> {
  const started = Date.now();
  syncTrace('walk start');
  try {
    const route = await walkOnce(pairing, key);
    syncTrace(`walk found ${route.base} after ${msSince(started)}`);
    return route;
  } catch (e) {
    syncTrace(`walk failed after ${msSince(started)}: ${String(e)}`);
    throw e;
  }
}

async function walkOnce(pairing: StoredPairing, key: string): Promise<Route> {
  // v0.21 D13: a 401 from ANY transport is conclusive and must stop the walk. The
  // desktop was found; it rejected us. Continuing to the next address would spend
  // three timeouts to reach the same answer and then report the wrong one.
  const attempts: (string | null)[] = [pairing.tsAddr, pairing.lanAddr];
  for (const addr of attempts) {
    if (!addr) continue;
    const base = `http://${addr}:${pairing.port}`;
    const probe = await probeHealth(base, pairing.token, pairing.vaultId);
    if (probe.result === 'unauthorized') return unpaired();
    if (probe.result === 'ok') {
      return found({
        base,
        token: pairing.token,
        vaultId: probe.vaultId,
        lanFallbackEnabled: probe.lanFallbackEnabled,
      });
    }
  }

  const rediscovered = await rediscoverViaZeroconf(pairing.vaultId);
  if (rediscovered) {
    const base = `http://${rediscovered}:${pairing.port}`;
    const probe = await probeHealth(base, pairing.token, pairing.vaultId);
    if (probe.result === 'unauthorized') return unpaired();
    if (probe.result === 'ok') {
      await updateLanAddr(rediscovered);
      return found({
        base,
        token: pairing.token,
        vaultId: probe.vaultId,
        lanFallbackEnabled: probe.lanFallbackEnabled,
      });
    }
  }
  unreachable = { key, at: Date.now() };
  recovery.failed();
  throw new DesktopUnreachableError();
}

/** The last failed walk, for `stillUnreachable`. Cleared by any successful one. */
let unreachable: UnreachableMark | null = null;

/** v0.31.8 (E): the first walk that finds the desktop after one that didn't. */
const recovery = createRecoveryEdge();
const reachableAgainListeners = new Set<() => void>();

/** Called once each time the desktop is found again after a walk that found nothing
 *  (`use-sync-trigger` starts a sync on it). Returns the unsubscribe. */
export function onDesktopReachableAgain(listener: () => void): () => void {
  reachableAgainListeners.add(listener);
  return () => {
    reachableAgainListeners.delete(listener);
  };
}

function found(route: Route): Route {
  unreachable = null;
  cached = route;
  if (recovery.found()) {
    // `.forEach`, not `for…of` — see `api/sync.ts`'s note on babel runtime helpers.
    reachableAgainListeners.forEach((listener) => {
      listener();
    });
  }
  return route;
}

/**
 * v0.31.8 (B): check the cached address before a sync run leans on it. The cache lives
 * for the session, so an address that worked before airplane mode, a Wi-Fi switch or a
 * sleeping laptop is still the one every request goes to first. A 3 s `/health` on it
 * costs one small request a minute while online, and when it fails the run's first
 * request walks at once instead of waiting on a dead connection.
 *
 * Never throws. A 401 only drops the route: the walk that follows sees it too and
 * unpairs through the one path that already does that correctly.
 *
 * v0.31.19: an `ok` answer is also the only refresh the route's own facts ever get, so
 * it replaces them (`afterRouteCheck`). Reading just `probe.result` left D6's privacy
 * gate judging a search against the `lanFallbackEnabled` this route was cached with,
 * for as long as the route kept working.
 */
export async function checkCachedRoute(): Promise<void> {
  const route = cached;
  if (!route) return;
  const probe = await probeHealth(route.base, route.token, route.vaultId, ROUTE_CHECK_TIMEOUT_MS);
  if (probe.result !== 'ok') syncTrace(`cached route ${route.base} ${probe.result}, dropped`);
  // A walk may have cached a newer route while this probe was out; the answer in hand
  // describes the route it replaced, so it says nothing about the one now cached.
  if (cached !== route) return;
  const next = afterRouteCheck(route, probe);
  if (next && next.lanFallbackEnabled !== route.lanFallbackEnabled) {
    syncTrace(`cached route ${route.base} lanFallback now ${next.lanFallbackEnabled}`);
  }
  cached = next;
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
  init?: {
    method?: string;
    /** Sent as JSON. v0.31.12: there is no way to send raw bytes here, on purpose: a
     * file goes through `uploadAttachment`, from disk. */
    body?: unknown;
    /** Abort after this long. v0.31.8: every request has a limit unless it says
     * otherwise (`requestTimeoutMs`): 10 s by default, a longer one for an Object page,
     * `null` for none. Before, only the interactive routes set one, and a sync request
     * sent to a dead cached address waited ~2 minutes for Android to give up. */
    timeoutMs?: number | null;
    /** v0.27: cancel from outside. The command channel parks a request for ~25s and
     * has to be able to abandon it the instant the app backgrounds — a timeout cannot
     * express that, because the wait is the point. */
    signal?: AbortSignal;
  },
  /** v0.31.24: 1 on the one resend after a restart refusal (`retryAfterRestart`). */
  attempt = 0,
): Promise<T> {
  const { base, token, vaultId } = await resolveBaseUrl();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let body: string | undefined;
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  const timeoutMs = requestTimeoutMs(init);
  const controller = timeoutMs === null ? null : new AbortController();
  const timer = controller === null ? null : setTimeout(() => controller.abort(), timeoutMs ?? 0);
  let res: Response;
  const sentAt = Date.now();
  try {
    res = await fetch(`${base}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      body,
      // A caller-supplied signal wins: only one route sets each, and the timeout is
      // the wrong tool for a request whose whole job is to wait.
      signal: init?.signal ?? controller?.signal,
    });
  } catch (e) {
    // v0.31.14: the command channel's own cancel is routine; everything else is traced.
    if (!init?.signal?.aborted) {
      syncTrace(`${init?.method ?? 'GET'} ${path.split('?')[0]} no answer after ${msSince(sentAt)}: ${String(e)}`);
    }
    // v0.27: an abort we asked for is not evidence of anything. The command channel
    // cancels its parked request on every background transition, and treating that as
    // a transport change would drop the resolved base URL — and so buy a fresh
    // `/health` probe walk — every time the app leaves the screen.
    if (!init?.signal?.aborted) {
      cached = null; // force re-resolution (transport may have changed) on the next call
    }
    // v0.31.8: our own limit ran out. Say so, rather than "Aborted", in Last error.
    if (controller?.signal.aborted) {
      throw new Error(`no answer from the desktop within ${Math.round((timeoutMs ?? 0) / 1000)} s`);
    }
    throw e;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  // v0.21 D13: the token this device holds is dead. Not retryable, so don't leave it
  // to a caller's error branch — clear the pairing and let `PairingGate` take over.
  if (isTerminalAuthFailure(res.status)) {
    // v0.30.2: unless a different Vault is the one refusing — then the address has
    // changed hands, not our credential. Drop the route and try again later.
    if (refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), vaultId)) {
      cached = null;
      throw new ApiError(res.status, 'a different Vault answered at this address');
    }
    unpaired();
  }
  // v0.31.24: a connection left over from before the desktop restarted phone sync.
  if (retryAfterRestart(res.status, res.headers.get(RESTARTED_HEADER), attempt)) {
    syncTrace(`${init?.method ?? 'GET'} ${path.split('?')[0]} refused by a restarted server, sending again`);
    return request<T>(path, init, attempt + 1);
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
 * v0.31.12: `PUT` an attachment's file to the desktop straight from disk.
 *
 * Not `request`: `fetch` takes the body as bytes, so the file had to be read whole
 * first, and a 150 MB video ended every sync in `OutOfMemoryError` (the app's heap is
 * 256 MB). `File.upload` hands OkHttp a body that copies the file to the socket 8 KB
 * at a time (expo-file-system's `FileSystemUploadTask.kt`, `asRequestBody`), so the
 * size of the file never reaches either heap. One path for every size.
 *
 * What it keeps from `request`: the route from `resolveBaseUrl` (so no desktop is still
 * `DesktopUnreachableError`), the token, a dropped route on any failure to get an
 * answer, and the same reading of a 401 (`lib/attachment-transfer.ts`). No time limit
 * on the whole transfer: the native client only gives up on a connect, or a single
 * read or write, that stalls for 60 s.
 */
async function uploadAttachment(
  id: string,
  objectId: string,
  localPath: string,
  mimeType: string | null,
  /** v0.31.14: called once the route is found, as the bytes start to go. */
  onTransferStart?: () => void,
): Promise<Attachment> {
  const { base, token, vaultId } = await resolveBaseUrl();
  const file = new File(localPath);
  // Said here rather than by the native call: a file that is gone is not a network
  // failure, and the catch below would drop a working route for it.
  if (!file.exists) throw new Error('the file is no longer on this phone');
  const { url, headers } = attachmentUploadRequest(base, token, { id, objectId, mimeType });
  let answer: UploadResult;
  const sentAt = Date.now();
  syncTrace(`upload ${id} start (${file.size ?? '?'} bytes)`);
  onTransferStart?.();
  try {
    answer = await file.upload(url, { httpMethod: 'PUT', uploadType: UploadType.BINARY_CONTENT, headers });
  } catch (e) {
    syncTrace(`upload ${id} failed after ${msSince(sentAt)}: ${String(e)}`);
    // No answer, or the connection broke part-way. A desktop that refuses the token
    // can also end here: it answers 401 and closes while the file is still being
    // written. The walk this forces asks `/health` and unpairs then.
    cached = null;
    throw e;
  }
  syncTrace(`upload ${id} answered ${answer.status} after ${msSince(sentAt)}`);
  const outcome = uploadOutcome(answer, vaultId);
  switch (outcome.kind) {
    case 'ok':
      return outcome.attachment;
    case 'unauthorized':
      return unpaired();
    case 'unreachable':
      cached = null;
      throw new ApiError(outcome.status, 'a different Vault answered at this address');
    case 'error':
      throw new ApiError(outcome.status, outcome.body);
  }
}

/**
 * v0.31.12: `GET` an attachment's file straight onto disk, for the same reason as
 * `uploadAttachment`. Through `fetch` the whole response sat in the Java heap as a
 * blob, was turned into a base64 string and then into an `ArrayBuffer` before it was
 * written. `File.downloadFileAsync` copies the response into `dest`
 * (`FileSystemDownload.kt`), overwriting what is there.
 *
 * On a failure part of a file may be left at `dest`; the caller removes it. No time
 * limit on the whole transfer; a connect or a read that stalls for 10 s ends it.
 */
async function downloadAttachment(id: string, dest: File): Promise<void> {
  const { base, token } = await resolveBaseUrl();
  const { url, headers } = attachmentDownloadRequest(base, token, id);
  const sentAt = Date.now();
  try {
    // v0.31.15: the `signal` is here for where the bytes are copied, not to cancel. With
    // no signal (and no progress callback) expo-file-system 56 copies the response body
    // on `expo.modules.AsyncFunctionQueue`, the ONE thread every Expo async call shares
    // (`FileSystemDownload.kt`: `input.copyTo(output)` outside `Dispatchers.IO`). A slow
    // download then held SecureStore, file moves and the rest of the app's native calls:
    // a sync sat 42 s on `loadPairing` behind photo downloads on 2026-10-01. With a
    // signal the copy runs on `Dispatchers.IO` (`streamWithProgress`).
    await File.downloadFileAsync(url, dest, { headers, idempotent: true, signal: new AbortController().signal });
    syncTrace(`download ${id} done after ${msSince(sentAt)}`);
  } catch (e) {
    syncTrace(`download ${id} failed after ${msSince(sentAt)}: ${String(e)}`);
    const failure = downloadFailure(e);
    if (failure.kind === 'error') throw new ApiError(failure.status, 'the desktop did not send the file');
    cached = null;
    if (failure.kind === 'no-answer') throw e;
    // A 401, and the download reports no headers to say which Vault sent it. The walk's
    // `/health` probe reads them: it unpairs (and throws) if our own Vault refused us.
    await resolveBaseUrl();
    throw new ApiError(401, 'a different Vault answered at this address');
  }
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
/**
 * v0.30.3 (D2): the phone's **Disconnect** — ask the desktop to revoke this device.
 *
 * Returns the raw status, or `null` when nothing answered; `disconnectOutcome` in
 * `lib/pairing-route` decides what that means. Deliberately NOT `request()`: that path
 * turns a 401 into `unpaired()`, which clears the pairing with reason `revoked` — the
 * wrong banner for a phone whose own user just pressed Disconnect. The caller clears
 * the pairing itself, with reason `disconnected`, once the desktop has been told (or
 * the user chose to forget it here anyway).
 *
 * `resolveBaseUrl` can still unpair on a 401 from its `/health` probe; that is a
 * desktop that already revoked this phone, so it is reported as a 401 here too.
 */
export async function disconnectSelf(timeoutMs = 8000): Promise<{ status: number } | null> {
  let base: string;
  let token: string;
  try {
    ({ base, token } = await resolveBaseUrl());
  } catch (e) {
    return e instanceof UnauthorizedError ? { status: 401 } : null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/devices/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    return { status: res.status };
  } catch {
    cached = null;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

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

/**
 * v0.25 (ADR-0037): why a remote search did not happen. Each value is a different
 * sentence on screen — collapsing them would tell the user "semantic search didn't run"
 * without telling them the one thing that decides what to do about it (open the laptop /
 * turn off the LAN fallback / try again).
 */
export type RemoteSearchFailure =
  /** D6: the connection to the desktop is still cleartext. Refused, not warned. */
  | 'cleartext'
  /** D5: no desktop answered — asleep, off the network, or a timeout on a bad link. */
  | 'unreachable'
  /** The desktop answered and the search itself failed. */
  | 'failed';

export type RemoteSearchOutcome =
  | { ok: true; ids: string[]; mode: RemoteSearchResponse['mode'] }
  | { ok: false; reason: RemoteSearchFailure };

/**
 * How long to wait for a remote search before falling back to local FTS.
 *
 * Generous on purpose. `ensure_embedder` spawns `llama-server` on demand and
 * `kill_if_idle` reaps it, so the **first** search after an idle desktop pays a model
 * load measured in seconds — a 5s timeout would make the cold path fail every time and
 * the warm path work, which reads as "semantic search is broken at random". Long enough
 * for that load, short enough that a dead link becomes a keyword search rather than a
 * screen the user is still watching.
 */
const REMOTE_SEARCH_TIMEOUT_MS = 30_000;

/**
 * D2/D5: send the query up, get ranked ids back — and **never throw**.
 *
 * Every failure below is a fallback, not an error. The caller's job on a false result is
 * to run the local FTS search and say which mode it ended up in (ADR-0037's third
 * consequence); an exception here would make the Search screen's error path decide that,
 * and a screen whose only exit is a catch block is how `Search.tsx` on the desktop hung
 * forever on a mount-effect mutation.
 *
 * A 401 is the one case with a side effect: `request` clears the stored pairing and
 * `PairingGate` redirects off the store, not off this throw — so swallowing it here
 * loses nothing and still routes the user to re-pair.
 */
export async function remoteSearch(query: string, limit = 50): Promise<RemoteSearchOutcome> {
  const trimmed = query.trim();
  if (!trimmed) return { ok: true, ids: [], mode: 'keyword' };

  // D6: refuse **before** composing the request. A refusal issued by the desktop would
  // arrive after the query had already crossed the cleartext wire, which is the one
  // thing this gate exists to prevent — the desktop refuses too, but that half is there
  // so the policy isn't enforced only by the client that benefits from skipping it.
  let resolved: { lanFallbackEnabled: boolean };
  try {
    resolved = await resolveBaseUrl();
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
  if (resolved.lanFallbackEnabled) return { ok: false, reason: 'cleartext' };

  try {
    const res = await request<RemoteSearchResponse>(
      `${SEARCH_PATH}?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
      { timeoutMs: REMOTE_SEARCH_TIMEOUT_MS },
    );
    // D3: report the mode the desktop says ran, never the mode we asked for.
    return { ok: true, ids: res.ids ?? [], mode: res.mode === 'hybrid' ? 'hybrid' : 'keyword' };
  } catch (e) {
    // A 403 here means the desktop's own D6 gate fired — the two views of
    // `allowLanFallback` disagreed, which is possible if the switch was flipped between
    // our probe and this request. Same sentence either way.
    if (e instanceof ApiError && e.status === 403) return { ok: false, reason: 'cleartext' };
    if (e instanceof ApiError) return { ok: false, reason: 'failed' };
    // Network error, abort, or `unpaired()`. Nothing here is worth a crash on a screen
    // that has a working offline answer sitting one function call away.
    return { ok: false, reason: 'unreachable' };
  }
}

/**
 * Classify what a history `request` threw. An `UnauthorizedError` is an `ApiError` with
 * 401, after `request` cleared the pairing; anything that is not an `ApiError` means
 * nothing answered. The 403 body is read for the desktop's cleartext token.
 */
function historyFailureOfRequestError(e: unknown): HistoryFailure {
  return e instanceof ApiError ? historyFailureForStatus(e.status, e.body) : historyFailureForStatus(null);
}

/**
 * v0.35 (ADR-0055 amendment, 2026-11-17): history follows remote search's cleartext
 * rule. The same check `remoteSearch` makes, before any request is composed: resolve
 * the route and refuse while the desktop's local-Wi-Fi fallback is on. A route that
 * cannot be resolved is offline.
 */
export async function historyRouteGate(): Promise<HistoryFailure | null> {
  let resolved: { lanFallbackEnabled: boolean } | null;
  try {
    resolved = await resolveBaseUrl();
  } catch {
    resolved = null;
  }
  return historyGate(resolved);
}

/**
 * v0.35 (ADR-0055): a Note's versions, newest first, from the desktop. Never throws;
 * the reasons and their sentences are `lib/note-history.ts`.
 *
 * Through `request`, so it gets the same route walk (Tailscale, then LAN, then mDNS),
 * the 10 s belief in a failed walk, the restart resend and the 401 unpairing as every
 * other call. Refused before sending while the cleartext LAN fallback is on
 * (`historyRouteGate`), and the desktop's own 403 reads the same way.
 */
export function fetchNoteVersions(objectId: string): Promise<HistoryOutcome<ObjectVersionSummary[]>> {
  return loadHistory(
    () => request<ObjectVersionsResponse>(objectVersionsPath(objectId)),
    parseVersionList,
    historyFailureOfRequestError,
    historyRouteGate,
  );
}

/** v0.35: one version with its body. A page's time limit (30 s), as a body can be
 *  long and a cold desktop slow. Never throws. */
export function fetchNoteVersion(
  objectId: string,
  versionId: string,
): Promise<HistoryOutcome<ObjectVersionResponse>> {
  return loadHistory(
    () => request<ObjectVersionResponse>(objectVersionPath(objectId, versionId), { timeoutMs: PAGE_TIMEOUT_MS }),
    parseVersion,
    historyFailureOfRequestError,
    historyRouteGate,
  );
}

/** Marks a 409 on its way through `loadHistory`, which only knows bodies and throws. It
 *  carries the desktop's current row, the 409's body (as PATCH's). */
class RestoreConflict {
  constructor(public current: TesseractObject) {}
}

/**
 * v0.35 (ADR-0055 amendment): restore a version on the desktop, carrying the note's
 * `modifiedAt` as this phone holds it. Never throws: a 409 (`ConflictError`) is
 * `conflict`, everything else a `HistoryFailure`, behind the same cleartext gate.
 *
 * A request that times out may still have restored on the desktop. That is safe: the
 * phone's `modifiedAt` is then stale, so a second attempt gets a 409 and pulls the
 * restored row instead of restoring twice.
 */
export async function restoreNoteVersion(
  objectId: string,
  versionId: string,
  modifiedAt: number,
): Promise<RestoreCallResult> {
  const outcome = await loadHistory<TesseractObject | RestoreConflict>(
    () =>
      request<ObjectVersionRestoreResponse>(objectVersionRestorePath(objectId, versionId), {
        method: 'POST',
        body: { modifiedAt } satisfies ObjectVersionRestoreRequest,
        timeoutMs: PAGE_TIMEOUT_MS,
      }).catch((e: unknown) => {
        if (e instanceof ConflictError) return new RestoreConflict(e.current);
        throw e;
      }),
    (body) => {
      if (body instanceof RestoreConflict) {
        // The 409 body is the note's current row; one for another note is not usable.
        const current = parseRestoredObject(body.current, objectId);
        return current ? new RestoreConflict(current) : null;
      }
      return parseRestoredObject(body, objectId);
    },
    historyFailureOfRequestError,
    historyRouteGate,
  );
  if (!outcome.ok) return { kind: 'failed', reason: outcome.reason };
  if (outcome.value instanceof RestoreConflict) return { kind: 'conflict', current: outcome.value.current };
  return { kind: 'ok', object: outcome.value };
}

export const api = {
  health: () => request<HealthResponse>('/health'),

  // v0.20.2 (ADR-0028): `sinceId` is the composite cursor's tiebreaker — omitted on
  // the first page of a run, then echoed from the previous page's `nextCursorId`.
  listObjectsSince: (since: number, sinceId = '', limit = 500) =>
    request<ObjectsPage>(
      `/objects?since=${since}&sinceId=${encodeURIComponent(sinceId)}&limit=${limit}`,
      { timeoutMs: PAGE_TIMEOUT_MS },
    ),
  pushObject: (obj: IncomingObject) => request<TesseractObject>('/objects', { method: 'POST', body: obj }),
  patchObject: (id: string, patch: PatchRequest) =>
    request<TesseractObject>(`/objects/${id}`, { method: 'PATCH', body: patch }),

  listCollections: () => request<Collection[]>('/collections'),

  listInsights: () => request<Insight[]>('/insights?status=pending'),

  listTombstonesSince: (since: number) =>
    request<Tombstone[]>(`/tombstones?since=${since}`, { timeoutMs: PAGE_TIMEOUT_MS }),

  listAttachments: (objectId: string) => request<Attachment[]>(`/objects/${objectId}/attachments`),
  // v0.31.12: both take a file, never bytes. An attachment is not read into memory to
  // move it (`uploadAttachment`, `downloadAttachment`); neither transfer has a time limit.
  downloadAttachment,
  putAttachment: uploadAttachment,

  // v0.31.8: no limit — the desktop's Sync can take minutes (unused by the app today).
  runSync: () => request<unknown>('/sync/run', { method: 'POST', timeoutMs: null }),

  // v0.11 D11 amendment (never in v0.10's original contract — see
  // docs/records/KNOWN_ISSUES.md §v0.10/§v0.11).
  listTags: () => request<Tag[]>('/tags'),
  listObjectTags: (objectId: string) => request<Tag[]>(`/objects/${objectId}/tags`),
  addTag: (objectId: string, name: string) =>
    request<Tag>(`/objects/${objectId}/tags`, { method: 'POST', body: { name } satisfies AddTagRequest }),
  removeTag: (objectId: string, tagId: string) =>
    request<void>(`/objects/${objectId}/tags/${tagId}`, { method: 'DELETE' }),
  listRelationships: (objectId: string) => request<RelationshipList>(`/objects/${objectId}/relationships`),

  // v0.27 (ADR-0042). `sendSyncReport` is how the desktop learns anything true about
  // this phone's queue; `pollCommands` is the parked long-poll that gives a desktop
  // "Sync now" somewhere to land. Both are about the *device*, not the Vault.
  sendSyncReport: (body: SyncReportRequest) =>
    request<void>('/devices/me/sync-report', { method: 'POST', body }),
  pollCommands: (signal: AbortSignal) =>
    request<DeviceCommandsResponse>('/devices/me/commands', { signal }),
};

export type { Relationship };
