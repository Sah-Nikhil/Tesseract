import { File } from 'expo-file-system';
import { IROH_ERRORS, isIrohAvailable } from '@modules/iroh-transport';
import type {
  AddTagRequest,
  Attachment,
  Collection,
  DeviceCommandsResponse,
  HealthResponse,
  IncomingObject,
  Insight,
  ObjectsPage,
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
import { RESTARTED_HEADER, SEARCH_PATH, TRANSCRIPTION_MODE_PATH, VAULT_ID_HEADER } from '@tesseract/shared';
import { retryAfterRestart } from '../lib/restart-retry';

import {
  attachmentDownloadRequest,
  attachmentUploadRequest,
  downloadFailure,
  uploadOutcome,
  type UploadAnswer,
} from '@/lib/attachment-transfer';
import { irohBase, irohErrorCode, irohPeerOf, IrohUnavailableError, pathOnBase, type IrohPeer } from '@/lib/iroh-route';
import {
  clearPairing,
  getPairingIdentityRevision,
  loadPairing,
  updateDesktopName,
  updateAddressHints,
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
  AnotherVaultError,
  ApiError,
  PairingChangedError,
  UnauthorizedError,
  WrongDesktopKeyError,
} from '@/lib/connection-errors';
import {
  classifyProbe,
  connectionFailureMessage,
  isTerminalAuthFailure,
  refusedByAnotherVault,
  type ProbeResult,
} from '@/lib/pairing-payload';
import type { UnpairReason } from '@/lib/pairing-route';
import { parseTranscriptionMode, type SendOutcome } from '@/lib/transcription-mode';
import { transcriptionModeStore } from '@/lib/transcription-mode-store';
import { followVaultIdChange } from '@/db/vault-switch';

import { ensureIrohStarted, irohDownload, irohFetch, irohUpload } from './iroh-fetch';
import { msSince, syncTrace } from './sync-trace';

export { AnotherVaultError, ApiError, PairingChangedError, UnauthorizedError, WrongDesktopKeyError };

/** D8: a stale `PATCH` comes back 409 with the current row — callers branch on this. */
export class ConflictError extends ApiError {
  constructor(public current: TesseractObject) {
    super(409, current);
  }
}

const irohPeers = new Map<string, IrohPeer>();

function irohPeerFor(base: string): IrohPeer {
  const peer = irohPeers.get(base);
  if (!peer) throw new Error('no iroh peer recorded for ' + base);
  return peer;
}

function send(base: string, path: string, init: RequestInit): Promise<Response> {
  return irohFetch(irohPeerFor(base), path, init);
}

function transportError(error: unknown): Error | null {
  const code = irohErrorCode(error);
  if (code === IROH_ERRORS.wrongKey) return new WrongDesktopKeyError();
  if (code === IROH_ERRORS.notPaired) return new UnauthorizedError(connectionFailureMessage('unauthorized'));
  return null;
}

/**
 * The first `/health` over iroh may include binding the endpoint, reaching a relay and
 * the QUIC handshake. 3 s (the TCP probe's limit) would fail a cold start that the
 * share task could still finish inside its own deadline.
 */
const IROH_PROBE_TIMEOUT_MS = 10_000;

/**
 * Throws `PairingChangedError` once the credential `generation` names is no longer stored.
 *
 * Review r10 (L1): `request`, `uploadAttachment` and `downloadAttachment` call it right
 * after each transport answer and first thing in each transport catch, before any D11
 * class (wrong key, another Vault, not paired) is made or `cached` is touched. A request
 * still in flight across a Disconnect and a new pair answers for the old credential: a
 * sync run joined by the new pairing's trigger ends at a D11 failure, and would store the
 * old desktop's sentence as Last error on a phone that has just paired.
 */
function assertGeneration(generation: number): void {
  if (generation !== getPairingIdentityRevision()) throw new PairingChangedError();
}

/**
 * Probe the pinned desktop key. A successful authenticated answer may refresh
 * address hints, Vault facts and transcription mode for this pairing generation.
 */
async function probeHealth(
  base: string,
  token: string,
  pairedVaultId: string,
  generation: number,
  timeoutMs = 3000,
): Promise<{ result: ProbeResult; vaultId: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // v0.31.11: taken before the request, so an answer that was already on its way when
  // the user changed the mode here is recognised as older than that change.
  const modeEpoch = transcriptionModeStore.epoch();
  try {
    const res = await send(base, '/health', {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    assertGeneration(generation);
    // Keep status classification in the pure pairing module for unit tests.
    let result = classifyProbe(res.status);
    // v0.30.2: a 401 from some *other* Vault is not our revocation. Treat that
    // address as not-ours-right-now and keep the credential; the Vault that issued
    // it may be back on the next attempt.
    if (
      result === 'unauthorized' &&
      refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), pairedVaultId)
    ) {
      result = 'another-vault';
    }
    if (result !== 'ok') return { result, vaultId: pairedVaultId };
    // v0.25 D6: read the transport's privacy state on the probe we are already making,
    // so a later remote search can be refused **before** the query is composed. A
    // separate round trip at search time would be the same answer, later, on the slow
    // path the user is waiting on.
    const body = await readHealthBody(res);
    assertGeneration(generation);
    // v0.30.2: our token was accepted, so this is the Vault we paired with even if
    // its id was re-minted since. Adopt the new id, so a later genuine revocation is
    // not mistaken for "another Vault answered".
    const vaultId = body?.vaultId || pairedVaultId;
    if (vaultId !== pairedVaultId) {
      await updateVaultId(vaultId, generation);
      assertGeneration(generation);
      // v0.31.15: the phone's notes belong to the same Vault under its new id.
      await followVaultIdChange(pairedVaultId, vaultId).catch(() => {});
      assertGeneration(generation);
    }
    // v0.30.3: a phone paired before the desktop sent its name learns it here.
    if (body?.desktopName) {
      await updateDesktopName(body.desktopName, generation);
      assertGeneration(generation);
    }
    // v0.31.11 (ADR-0050): the desktop's transcription mode rides the same answer.
    // Not awaited: the probe's caller is a request someone is waiting on. A body that
    // did not parse says nothing about the mode, so nothing is adopted from it.
    if (body) syncTranscriptionMode(base, token, generation, body, modeEpoch);
    if (body) await refreshHealthHints(body, base, generation);
    return { result, vaultId };
  } catch (e) {
    if (e instanceof PairingChangedError) throw e;
    const classified = transportError(e);
    if (classified instanceof WrongDesktopKeyError) return { result: 'wrong-key', vaultId: pairedVaultId };
    if (classified instanceof UnauthorizedError) return { result: 'unauthorized', vaultId: pairedVaultId };
    // No answer: the desktop may be offline or the probe timed out.
    return { result: 'unreachable', vaultId: pairedVaultId };
  } finally {
    clearTimeout(timer);
  }
}

/** Store direct and relay hints from a response authenticated under this pairing. */
async function refreshHealthHints(body: HealthResponse, base: string, generation: number): Promise<void> {
  assertGeneration(generation);
  if (!Array.isArray((body as HealthResponse & { irohAddrs?: unknown }).irohAddrs)) return;
  const hints = body as HealthResponse & { irohAddrs: string[]; relayUrl?: string | null };
  if (!hints.irohAddrs.every((addr) => typeof addr === 'string') ||
      !(hints.relayUrl === null || typeof hints.relayUrl === 'string')) return;
  await updateAddressHints(hints.irohAddrs, hints.relayUrl, generation);
  assertGeneration(generation);
  const peer = irohPeers.get(base);
  if (peer) {
    peer.addrs = [...hints.irohAddrs];
    peer.relayUrl = hints.relayUrl;
  }
}

/** Parse the authenticated health response. */
async function readHealthBody(res: Response): Promise<HealthResponse | null> {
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
 *
 * v0.32 Stage A: only while `generation` is still the stored credential, both before the
 * desktop's mode is learned and before anything is sent back to `base`.
 */
function syncTranscriptionMode(
  base: string,
  token: string,
  generation: number,
  body: HealthResponse,
  epoch: number,
): void {
  if (generation !== getPairingIdentityRevision()) return;
  void transcriptionModeStore
    // v0.31.22: the desktop's mode and when it was chosen, so `reconcile` can order it
    // against a change this phone is holding.
    .learn(body.transcriptionMode, epoch, body.transcriptionModeChangedAt)
    .then((send) => (send === null ? undefined : sendPendingTranscriptionMode(base, token, generation)))
    .catch(() => {});
}

let modeSendInFlight: Promise<void> | null = null;
/** v0.32 Stage A: the credential generation `modeSendInFlight` is sending under. */
let modeSendGeneration = -1;

/**
 * `PUT` the pending mode to the address a probe just answered on. One send at a time:
 * a second caller joins the first. If the user changed the mode again while a send was
 * out, the newer one goes next; a failure leaves the change pending for the next probe.
 *
 * A plain `fetch`, not `request`: this runs from inside a probe, before the route is
 * cached, and `request` would start another walk to find one. It is also best effort,
 * so a failure here must not drop the cached route or unpair the phone; the next real
 * request finds either problem by itself.
 *
 * v0.32 Stage A: a send stops as soon as `generation` is no longer the stored
 * credential, and an answer from the old desktop is not recorded: the change stays
 * pending for the new pairing's first probe. A caller for a newer pairing waits for the
 * old send to stop, then starts its own instead of joining it.
 */
function sendPendingTranscriptionMode(base: string, token: string, generation: number): Promise<void> {
  if (modeSendInFlight && modeSendGeneration !== generation) {
    return modeSendInFlight.then(() => sendPendingTranscriptionMode(base, token, generation));
  }
  modeSendGeneration = generation;
  modeSendInFlight ??= (async () => {
    for (;;) {
      if (generation !== getPairingIdentityRevision()) return;
      const { mode, pending } = transcriptionModeStore.get();
      if (!pending) return;
      const outcome = await putTranscriptionMode(base, token, mode, transcriptionModeStore.get().changedAt);
      if (generation !== getPairingIdentityRevision()) return;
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
    const res = await send(base, TRANSCRIPTION_MODE_PATH, {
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
    const { base, token, generation } = await resolvePeer();
    await sendPendingTranscriptionMode(base, token, generation);
  } catch {
    // Not paired, unreachable, or unpaired by the walk: all of them leave it pending.
  }
}

interface Route {
  base: string;
  token: string;
  vaultId: string;
  /** v0.32 Stage A: `getPairingIdentityRevision()` when this route was found. A route
   *  is only ever used under the credential it was found for. */
  generation: number;
}
let cached: Route | null = null;

/**
 * v0.32 Stage A: the credential generation the route state below belongs to. Before
 * this, a Disconnect followed by a new pairing in the same process kept `cached`, so the
 * first request after the re-pair sent the OLD token to the OLD desktop (over iroh, its
 * old key), and the 401 it earned then cleared the NEW pairing (2026-10-17 review,
 * finding 2). Everything that remembers a route is dropped when the generation moves.
 */
let routeGeneration = -1;

function adoptGeneration(generation: number): void {
  if (generation === routeGeneration) return;
  routeGeneration = generation;
  cached = null;
  unreachable = null;
  irohPeers.clear();
}

async function resolvePeer(): Promise<Route> {
  // Synchronous on purpose: the common case must not read SecureStore per request.
  if (cached && cached.generation === getPairingIdentityRevision()) return cached;
  const pairing = await loadPairing();
  const generation = getPairingIdentityRevision();
  adoptGeneration(generation);
  if (!pairing) throw new Error('not paired');
  if (cached && cached.generation === generation) return cached;
  // v0.31.1: a walk that just failed is believed for a few seconds (`lib/reachability.ts`),
  // or every request in an offline sync run walks again: ~90 s of "Syncing…" per run.
  // v0.32 Stage A: the generation is in the key, so neither the mark nor a shared walk
  // of a previous pairing is ever taken for this one.
  const key = `${generation}|${pairingKey(pairing)}`;
  if (stillUnreachable(unreachable, key, Date.now())) throw new DesktopUnreachableError();
  // v0.31.14: a request arriving during a walk waits for it instead of starting its own.
  return sharedWalk(key, () => dialStoredPeer(pairing, key, generation));
}

type StoredPairing = NonNullable<Awaited<ReturnType<typeof loadPairing>>>;

const sharedWalk = createSharedWalk<Route>();

async function dialStoredPeer(pairing: StoredPairing, key: string, generation: number): Promise<Route> {
  const started = Date.now();
  syncTrace('iroh dial start');
  if (!isIrohAvailable()) throw new IrohUnavailableError();
  await ensureIrohStarted();
  assertGeneration(generation);
  const peer = irohPeerOf(pairing);
  const base = irohBase(peer);
  irohPeers.set(base, peer);
  const probe = await probeHealth(base, pairing.token, pairing.vaultId, generation, IROH_PROBE_TIMEOUT_MS);
  assertGeneration(generation);
  if (probe.result === 'unauthorized') return unpaired(generation);
  if (probe.result === 'wrong-key') throw new WrongDesktopKeyError();
  if (probe.result === 'another-vault') throw new AnotherVaultError();
  if (probe.result === 'ok') {
    syncTrace(`iroh dial found ${base} after ${msSince(started)}`);
    return found({ base, token: pairing.token, vaultId: probe.vaultId, generation });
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
  // v0.32 Stage A: a walk that outlived its pairing (Disconnect and a new pair while it
  // ran) found a desktop for a credential that is gone. Caching it would hand the old
  // token to the next request.
  assertGeneration(route.generation);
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
 * A successful answer refreshes the cached Vault id and the stored address hints.
 */
export async function checkCachedRoute(): Promise<void> {
  const route = cached;
  // v0.32 Stage A: a route of a previous pairing is dropped by the next resolve, unprobed.
  if (!route || route.generation !== getPairingIdentityRevision()) return;
  let probe: Awaited<ReturnType<typeof probeHealth>>;
  try {
    probe = await probeHealth(route.base, route.token, route.vaultId, route.generation, ROUTE_CHECK_TIMEOUT_MS);
  } catch {
    // `PairingChangedError`: the route belongs to a pairing that is gone; the next
    // resolve drops it.
    return;
  }
  if (probe.result !== 'ok') syncTrace(`cached route ${route.base} ${probe.result}, dropped`);
  // A walk may have cached a newer route while this probe was out; the answer in hand
  // describes the route it replaced, so it says nothing about the one now cached.
  if (cached !== route) return;
  const next = afterRouteCheck(route, probe);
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
 *
 * v0.32 Stage A: `generation` is the credential the refused request carried. A refusal
 * of a previous pairing's token (a request still in flight across a Disconnect and a
 * new pair) says nothing about the pairing stored now, and must not clear it. Nor may it
 * throw D11's "no longer paired" (review r9, L2): a sync run ends at that sentence and
 * stores it as Last error, on a phone that has just paired. It throws
 * `PairingChangedError`, which a run's step catches and goes on from.
 */
function unpaired(
  generation: number,
  reason: UnpairReason = 'revoked',
  error: Error = new UnauthorizedError('this device is no longer paired with the desktop'),
): never {
  if (generation !== getPairingIdentityRevision()) throw new PairingChangedError();
  cached = null;
  void clearPairing(reason);
  throw error;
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
  const { base, token, vaultId, generation } = await resolvePeer();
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
    res = await send(base, path, {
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
    assertGeneration(generation);
    // v0.27: an abort we asked for is not evidence of anything. The command channel
    // cancels its parked request on every background transition, and treating that as
    // a transport change would drop the resolved base URL — and so buy a fresh
    // `/health` probe walk — every time the app leaves the screen.
    if (!init?.signal?.aborted) {
      cached = null; // force a fresh authenticated probe on the next call
    }
    // v0.31.8: our own limit ran out. Say so, rather than "Aborted", in Last error.
    if (controller?.signal.aborted) {
      throw new Error(`no answer from the desktop within ${Math.round((timeoutMs ?? 0) / 1000)} s`);
    }
    const classified = transportError(e);
    if (classified instanceof UnauthorizedError) unpaired(generation);
    throw classified ?? e;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  assertGeneration(generation);

  // v0.21 D13: the token this device holds is dead. Not retryable, so don't leave it
  // to a caller's error branch — clear the pairing and let `PairingGate` take over.
  if (isTerminalAuthFailure(res.status)) {
    // v0.30.2: unless a different Vault is the one refusing — then the address has
    // changed hands, not our credential. Drop the route and try again later.
    if (refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), vaultId)) {
      cached = null;
      throw new AnotherVaultError();
    }
    unpaired(generation);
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
    const answer = (await res.json()) as T;
    assertGeneration(generation);
    if (path === '/health') await refreshHealthHints(answer as HealthResponse, base, generation);
    return answer;
  }
  const bytes = await res.arrayBuffer();
  assertGeneration(generation);
  return bytes as unknown as T;
}

/** The path part of a transfer URL built on `base` (`lib/attachment-transfer.ts`). */
function requirePath(url: string, base: string): string {
  const path = pathOnBase(url, base);
  if (path === null) throw new Error(`transfer URL ${url} is not on ${base}`);
  return path;
}

/**
 * Stream an attachment from disk through the native iroh module. A transfer has no
 * whole-file timeout; the caller retains the same route and auth handling as JSON calls.
 */
async function uploadAttachment(
  id: string,
  objectId: string,
  localPath: string,
  mimeType: string | null,
  /** v0.31.14: called once the route is found, as the bytes start to go. */
  onTransferStart?: () => void,
): Promise<Attachment> {
  const { base, token, vaultId, generation } = await resolvePeer();
  const file = new File(localPath);
  // Said here rather than by the native call: a file that is gone is not a network
  // failure, and the catch below would drop a working route for it.
  if (!file.exists) throw new Error('the file is no longer on this phone');
  const { url, headers } = attachmentUploadRequest(base, token, { id, objectId, mimeType });
  const peer = irohPeerFor(base);
  let answer: UploadAnswer;
  const sentAt = Date.now();
  syncTrace(`upload ${id} start (${file.size ?? '?'} bytes)`);
  onTransferStart?.();
  try {
    // v0.32 Stage A: over iroh the file streams from disk in Rust, never through JS.
    answer = await irohUpload(peer, requirePath(url, base), headers, file.uri);
  } catch (e) {
    syncTrace(`upload ${id} failed after ${msSince(sentAt)}: ${String(e)}`);
    assertGeneration(generation);
    const classified = transportError(e);
    if (classified instanceof UnauthorizedError) unpaired(generation);
    if (classified) throw classified;
    cached = null;
    throw e;
  }
  syncTrace(`upload ${id} answered ${answer.status} after ${msSince(sentAt)}`);
  assertGeneration(generation);
  const outcome = uploadOutcome(answer, vaultId);
  switch (outcome.kind) {
    case 'ok':
      return outcome.attachment;
    case 'unauthorized':
      return unpaired(generation);
    case 'unreachable':
      cached = null;
      throw new AnotherVaultError();
    case 'error':
      throw new ApiError(outcome.status, outcome.body);
  }
}

/** Stream an attachment directly to the destination file through native iroh. */
async function downloadAttachment(id: string, dest: File): Promise<void> {
  const { base, token, generation } = await resolvePeer();
  const { url, headers } = attachmentDownloadRequest(base, token, id);
  const peer = irohPeerFor(base);
  const sentAt = Date.now();
  try {
    await irohDownload(peer, requirePath(url, base), headers, dest.uri);
    syncTrace(`download ${id} done after ${msSince(sentAt)}`);
  } catch (error) {
    syncTrace(`download ${id} failed after ${msSince(sentAt)}: ${String(error)}`);
    assertGeneration(generation);
    const classified = transportError(error);
    if (classified instanceof UnauthorizedError) {
      unpaired(generation);
    }
    if (classified) throw classified;
    const failure = downloadFailure(error);
    if (failure.kind === 'error') throw new ApiError(failure.status, 'the desktop did not send the file');
    cached = null;
    if (failure.kind === 'no-answer') throw error;
    // The new pairing's own failure is its own; one that comes back after the credential
    // moved says nothing about this download's.
    try {
      await resolvePeer();
    } catch (e) {
      assertGeneration(generation);
      throw e;
    }
    assertGeneration(generation);
    throw new AnotherVaultError();
  }
  // A file sent for a credential that is gone (possibly another Vault's): the caller
  // deletes it on the throw.
  assertGeneration(generation);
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
 * `resolvePeer` can still unpair on a 401 from its `/health` probe; that is a
 * desktop that already revoked this phone, so it is reported as a 401 here too.
 */
export async function disconnectSelf(timeoutMs = 8000): Promise<{ status: number } | null> {
  let base: string;
  let token: string;
  let generation: number;
  try {
    ({ base, token, generation } = await resolvePeer());
  } catch (e) {
    if (e instanceof WrongDesktopKeyError || e instanceof AnotherVaultError) throw e;
    return e instanceof UnauthorizedError ? { status: 401 } : null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await send(base, '/devices/me', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    assertGeneration(generation);
    const current = await loadPairing();
    if (res.status === 401 && current &&
        refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), current.vaultId)) {
      throw new AnotherVaultError();
    }
    return { status: res.status };
  } catch (error) {
    const classified = transportError(error);
    if (classified instanceof WrongDesktopKeyError || error instanceof AnotherVaultError) {
      throw classified ?? error;
    }
    cached = null;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairWithDesktop(peer: IrohPeer, body: PairRequest): Promise<PairResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100_000);
  try {
    await ensureIrohStarted();
    const res = await irohFetch(peer, '/pair', {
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
  } catch (error) {
    throw transportError(error) ?? error;
  } finally {
    clearTimeout(timer);
  }
}

/** Semantic search falls back to local results with a specific reason. */
export type RemoteSearchFailure =
  | 'unreachable'
  | 'revoked'
  | 'another-vault'
  | 'wrong-key'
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

  try {
    const res = await request<RemoteSearchResponse>(
      `${SEARCH_PATH}?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
      { timeoutMs: REMOTE_SEARCH_TIMEOUT_MS },
    );
    // D3: report the mode the desktop says ran, never the mode we asked for.
    return { ok: true, ids: res.ids ?? [], mode: res.mode === 'hybrid' ? 'hybrid' : 'keyword' };
  } catch (e) {
    if (e instanceof WrongDesktopKeyError) return { ok: false, reason: 'wrong-key' };
    if (e instanceof AnotherVaultError) return { ok: false, reason: 'another-vault' };
    if (e instanceof UnauthorizedError) return { ok: false, reason: 'revoked' };
    if (e instanceof ApiError) return { ok: false, reason: 'failed' };
    // Network error, abort, or `unpaired()`. Nothing here is worth a crash on a screen
    // that has a working offline answer sitting one function call away.
    return { ok: false, reason: 'unreachable' };
  }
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
