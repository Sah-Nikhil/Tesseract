import { File, UploadType, type UploadResult } from 'expo-file-system';
import { Platform } from 'react-native';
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
  PartialAcceptAfter,
  PartialAcceptAfterRequest,
  PartialAcceptAfterResponse,
  HindiScript,
  HindiScriptRequest,
  HindiScriptResponse,
  RomanizeOverridesBody,
  SyncCompat,
} from '@tesseract/shared';
import {
  objectVersionPath,
  objectVersionRestorePath,
  objectVersionsPath,
  PARTIAL_ACCEPT_AFTER_PATH,
  parsePartialAcceptAfter,
  HINDI_SCRIPT_PATH,
  parseHindiScript,
  RESTARTED_HEADER,
  routeOpenToAnyProtocol,
  SEARCH_PATH,
  syncCompatFromHealth,
  syncCompatFromRefusal,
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
  getCredentialGeneration,
  isCredentialCurrent,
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
  PairingChangedError,
  SyncRunSupersededError,
  assertOwner,
  ownerAllows,
  type RunOwner,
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
  NO_LOCAL_NETWORK_STATUS,
  refusedByAnotherVault,
  type ProbeResult,
} from '@/lib/pairing-payload';
import { isTailscaleAddress, waitForLocalNetwork } from '@/lib/local-network';
import { desktopTakesPartialMark, parseTranscriptionMode, type SendOutcome } from '@/lib/transcription-mode';
import {
  acceptCompat,
  authHeaders,
  compatFor,
  gateRequest,
  nextSendOrder,
  routeKey,
  SyncPausedError,
  type BoundCompat,
} from '@/lib/sync-compat';
import { transcriptionModeStore } from '@/lib/transcription-mode-store';
import { partialAcceptStore } from '@/lib/partial-accept-store';
import { hindiScriptStore } from '@/lib/hindi-script-store';
import type { SettingSendOutcome } from '@/lib/synced-setting';

import { getDataVaultId, getVaultSettingScope } from '../db/vault-switch';
import { LocalVaultMismatchError } from '../db/pairingBound';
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
/** v0.37.1 round 10 (review of round 10, finding 1): what a read `/health` body says, kept until
 *  the caller knows whether its route is the one in use (`adoptProbe`). */
interface HealthAnswer {
  body: HealthResponse | null;
  compat: SyncCompat;
  /** `nextSendOrder()` taken as the probe was sent. */
  sentOrder: number;
  modeEpoch: number;
  partialEpoch: number;
  scriptEpoch: number;
}

interface ProbeOutcome {
  result: ProbeResult;
  lanFallbackEnabled: boolean;
  vaultId: string;
  /** Set for an `ok` answer. */
  answer?: HealthAnswer;
}

async function probeHealth(
  base: string,
  token: string,
  pairedVaultId: string,
  settingScope: string,
  timeoutMs = 3000,
): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // v0.31.11: taken before the request, so an answer that was already on its way when
  // the user changed the mode here is recognised as older than that change.
  const modeEpoch = transcriptionModeStore.forScope(settingScope).epoch();
  // v0.37: the same for the incomplete-transcript threshold.
  const partialEpoch = partialAcceptStore.forScope(settingScope).epoch();
  // v0.37.1: and for the Hindi script.
  const scriptEpoch = hindiScriptStore.forScope(settingScope).epoch();
  // v0.37.1 round 10: the probe's place among every request sent, so an answer that arrives
  // after a newer one about the same route is recognised as older (`acceptCompat`).
  const sentOrder = nextSendOrder();
  try {
    const res = await fetch(`${base}/health`, {
      headers: authHeaders(token),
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
    // its id was re-minted since. v0.37.1 round 11 (review of round 10, finding 2): the new id
    // and the desktop's name are stored by the caller (`adoptIdentity`), only while this probe's
    // pairing is still the one stored.
    const vaultId = typeof body?.vaultId === 'string' && body.vaultId !== '' ? body.vaultId : pairedVaultId;
    // v0.37.1 round 10 (ADR-0059): whether this desktop speaks this phone's sync protocol, and
    // the settings it serves. Nothing is adopted here: the caller does it (`adoptProbe`) once it
    // knows this route is the one in use (review of round 10, finding 1). A body that did not
    // parse, or a desktop that names no protocol, pauses sync.
    const answer: HealthAnswer = {
      body,
      compat: syncCompatFromHealth(body),
      sentOrder,
      modeEpoch,
      partialEpoch,
      scriptEpoch,
    };
    return { result, lanFallbackEnabled: body?.lanFallbackEnabled !== false, vaultId, answer };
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

/** v0.37.2 (review round 3, S1): one setting's send loop for a pairing credential, and who it
 *  sends for: a probe's sync run (its `RunOwner`) or the user (`undefined`, always current). */
interface SettingLoop {
  done: Promise<void>;
  owners: (RunOwner | undefined)[];
}

/**
 * v0.37.2 (review round 3, S1): send a setting's pending change, one loop per credential, shared by
 * whoever asks: the user's Settings (no owner) and a probe that found the desktop behind this
 * phone's change (the probe's sync run). The loop runs only while one of the callers that share it
 * still owns it, and that is checked before the protocol re-read, before the `PUT` is sent, and
 * before the reply is adopted (`store.sent`), on every iteration. A loop whose owners have all gone
 * stops with the change still pending; a caller that joined it and is still current then sends it
 * itself, so the user's intent is never lost to a cancelled probe resend.
 */
function runSettingSend<V, O extends { ok: boolean }>(
  loops: Map<number, SettingLoop>,
  route: Route,
  owner: RunOwner | undefined,
  store: { ready(): Promise<void>; isHydrated(): boolean; epoch(): number; sent(value: V, outcome: O): void },
  read: () => { value: V; pending: boolean; changedAt: number },
  put: (route: Route, value: V, changedAt: number, stillOwned: () => boolean) => Promise<O>,
): Promise<void> {
  const existing = loops.get(route.generation);
  if (existing) {
    existing.owners.push(owner);
    return existing.done.then(() =>
      ownerAllows(owner) && isRouteInUse(route) && read().pending
        ? runSettingSend(loops, route, owner, store, read, put)
        : undefined,
    );
  }
  const owners: (RunOwner | undefined)[] = [owner];
  const stillOwned = () => owners.some((o) => ownerAllows(o));
  const done = (async () => {
    await store.ready();
    if (!store.isHydrated()) return;
    for (;;) {
      if (!stillOwned()) return;
      const { value, pending, changedAt } = read();
      if (!pending) return;
      const sentEpoch = store.epoch();
      const outcome = await put(route, value, changedAt, stillOwned);
      // A reply that lands after every owner of the send has gone is not adopted: the change
      // stays pending for a current caller.
      if (!isRouteInUse(route) || !stillOwned()) return;
      if (store.epoch() === sentEpoch) store.sent(value, outcome);
      if (!outcome.ok) return;
    }
  })().finally(() => {
    loops.delete(route.generation);
  });
  loops.set(route.generation, { done, owners });
  return done;
}

/**
 * v0.31.11 (ADR-0050): adopt the desktop's transcription mode, or send this phone's
 * pending change to it. The rules are `lib/transcription-mode.ts`. Never throws and is
 * never awaited by a probe.
 */
function syncTranscriptionMode(route: Route, body: HealthResponse, epoch: number, owner?: RunOwner): void {
  const store = transcriptionModeStore.forScope(route.settingScope);
  void store
    // v0.31.22: the desktop's mode and when it was chosen, so `reconcile` can order it
    // against a change this phone is holding.
    .learn(body.transcriptionMode, epoch, body.transcriptionModeChangedAt, () => store.isHydrated() && isRouteInUse(route) && ownerAllows(owner))
    .then((send) => (send === null ? undefined : sendPendingTranscriptionMode(route, owner)))
    .catch(() => {});
}

const modeSends = new Map<number, SettingLoop>();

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
function sendPendingTranscriptionMode(route: Route, owner?: RunOwner): Promise<void> {
  const store = transcriptionModeStore.forScope(route.settingScope);
  return runSettingSend(modeSends, route, owner, store, () => {
    const { mode, pending, changedAt } = store.get();
    return { value: mode, pending, changedAt };
  }, putTranscriptionMode);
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
  route: Route,
  mode: TranscriptionMode,
  changedAt: number,
  stillOwned: () => boolean = () => true,
): Promise<SendOutcome> {
  // v0.37.1 round 10 (ADR-0059): never to a desktop on another sync protocol; the change stays
  // pending until both match. Round 11 (review of round 10, finding 2): and only to the route in
  // use for the current pairing, so a send loop started for a previous one sends nothing.
  // v0.37.2 (review round 3, S1): the send's owners are checked through the protocol re-read and
  // again right before dispatch.
  if (!stillOwned() || !(await settingWriteAllowed(route, stillOwned)) || !isRouteInUse(route) || !stillOwned()) {
    return { ok: false };
  }
  const { base, token } = route;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs() ?? 0);
  try {
    const res = await fetch(`${base}${TRANSCRIPTION_MODE_PATH}`, {
      method: 'PUT',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, changedAt } satisfies TranscriptionModeRequest),
      signal: controller.signal,
    });
    if (!isRouteInUse(route)) return { ok: false };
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
 * v0.37 (ADR-0058, 2026-12-08): adopt the desktop's incomplete-transcript threshold, or send
 * this phone's pending change — the transcription mode's rules (`lib/synced-setting.ts`).
 * Never throws and is never awaited by a probe.
 */
function syncPartialAcceptAfter(route: Route, body: HealthResponse, epoch: number, owner?: RunOwner): void {
  const store = partialAcceptStore.forScope(route.settingScope);
  void store
    .learn(body.partialAcceptAfter, epoch, body.partialAcceptAfterChangedAt, () => store.isHydrated() && isRouteInUse(route) && ownerAllows(owner))
    .then((send) => (send === null ? undefined : sendPendingPartialAcceptAfter(route, owner)))
    .catch(() => {});
}

const partialSends = new Map<number, SettingLoop>();

function sendPendingPartialAcceptAfter(route: Route, owner?: RunOwner): Promise<void> {
  const store = partialAcceptStore.forScope(route.settingScope);
  return runSettingSend(partialSends, route, owner, store, () => store.get(), putPartialAcceptAfter);
}

async function putPartialAcceptAfter(
  route: Route,
  value: PartialAcceptAfter,
  changedAt: number,
  stillOwned: () => boolean = () => true,
): Promise<SettingSendOutcome<PartialAcceptAfter>> {
  // v0.37.2 (review round 3, S1): the send's owners are checked through the protocol re-read and
  // again right before dispatch.
  if (!stillOwned() || !(await settingWriteAllowed(route, stillOwned)) || !isRouteInUse(route) || !stillOwned()) {
    return { ok: false };
  }
  const { base, token } = route;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs() ?? 0);
  try {
    const res = await fetch(`${base}${PARTIAL_ACCEPT_AFTER_PATH}`, {
      method: 'PUT',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ value, changedAt } satisfies PartialAcceptAfterRequest),
      signal: controller.signal,
    });
    if (!isRouteInUse(route) || !res.ok) return { ok: false };
    try {
      const answer = (await res.json()) as PartialAcceptAfterResponse;
      if (typeof answer?.changedAt !== 'number') return { ok: true };
      return { ok: true, stored: { value: parsePartialAcceptAfter(answer.value), changedAt: answer.changedAt } };
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * v0.37.1 (ADR-0060, 2026-12-10): adopt the desktop's Hindi script, or send this phone's pending
 * change — the transcription mode's rules (`lib/synced-setting.ts`). An adopted change reaches
 * the memos through the store's listener (`useHindiScriptRederive`) and the next pull's
 * `rederiveTranscripts`. Never throws and is never awaited by a probe.
 */
function syncHindiScript(route: Route, body: HealthResponse, epoch: number, owner?: RunOwner): void {
  const store = hindiScriptStore.forScope(route.settingScope);
  void store
    .learn(body.hindiScript, epoch, body.hindiScriptChangedAt, () => store.isHydrated() && isRouteInUse(route) && ownerAllows(owner))
    .then((send) => (send === null ? undefined : sendPendingHindiScript(route, owner)))
    .catch(() => {});
}

const scriptSends = new Map<number, SettingLoop>();

function sendPendingHindiScript(route: Route, owner?: RunOwner): Promise<void> {
  const store = hindiScriptStore.forScope(route.settingScope);
  return runSettingSend(scriptSends, route, owner, store, () => store.get(), putHindiScript);
}

async function putHindiScript(
  route: Route,
  value: HindiScript,
  changedAt: number,
  stillOwned: () => boolean = () => true,
): Promise<SettingSendOutcome<HindiScript>> {
  // v0.37.2 (review round 3, S1): the send's owners are checked through the protocol re-read and
  // again right before dispatch.
  if (!stillOwned() || !(await settingWriteAllowed(route, stillOwned)) || !isRouteInUse(route) || !stillOwned()) {
    return { ok: false };
  }
  const { base, token } = route;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs() ?? 0);
  try {
    const res = await fetch(`${base}${HINDI_SCRIPT_PATH}`, {
      method: 'PUT',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ value, changedAt } satisfies HindiScriptRequest),
      signal: controller.signal,
    });
    if (!isRouteInUse(route) || !res.ok) return { ok: false };
    try {
      const answer = (await res.json()) as HindiScriptResponse;
      if (typeof answer?.changedAt !== 'number') return { ok: true };
      return { ok: true, stored: { value: parseHindiScript(answer.value), changedAt: answer.changedAt } };
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** v0.37.1: the user changed the Hindi script in this phone's Settings: tell the desktop now
 *  rather than at the next probe. Never throws; unreachable leaves it pending. */
export async function pushHindiScript(): Promise<void> {
  try {
    await sendPendingHindiScript(await resolveBaseUrl());
  } catch {
    // Not paired or unreachable: the next probe that finds the desktop sends it.
  }
}

/** v0.37: the user changed the threshold in this phone's Settings: tell the desktop now
 *  rather than at the next probe. Never throws; unreachable leaves it pending. */
export async function pushPartialAcceptAfter(): Promise<void> {
  try {
    await sendPendingPartialAcceptAfter(await resolveBaseUrl());
  } catch {
    // Not paired or unreachable: the next probe that finds the desktop sends it.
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
    await sendPendingTranscriptionMode(await resolveBaseUrl());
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
  settingScope: string;
  base: string;
  token: string;
  vaultId: string;
  lanFallbackEnabled: boolean;
  localVaultMismatch: boolean;
  /** v0.37.1 round 11 (review of round 10, finding 2): the pairing credential this route was
   *  found under (`getCredentialGeneration`). A route of a previous pairing is never used. */
  generation: number;
}
let cached: Route | null = null;

/** Whether `generation` is still this phone's pairing credential. */
function isCurrentPairing(generation: number): boolean {
  return isCredentialCurrent(generation);
}

/** Forget `route` if it is the cached one; a newer route cached since stays. */
function dropRoute(route: Route): void {
  if (cached === route) cached = null;
}

/** Only the active pairing and route can send or apply settings. */
function isRouteInUse(route: Route): boolean {
  return cached !== null && cached.generation === route.generation &&
    cached.vaultId === route.vaultId && routeKey(cached) === routeKey(route) &&
    isCurrentPairing(route.generation);
}

/**
 * v0.30.2 / v0.30.3 / v0.31.15: what an `ok` probe teaches about the pairing it answered: a
 * re-minted Vault id (and the notes that follow it) and the desktop's name. v0.37.1 round 11
 * (review of round 10, finding 2): only into the pairing the probe was sent with; each write
 * checks the stored token itself, so a re-pair during the awaits changes nothing.
 */
async function adoptIdentity(token: string, pairedVaultId: string, probe: ProbeOutcome, owner?: RunOwner): Promise<void> {
  // v0.37.2 (review round 2): a probe a sync run sent is adopted only while that run is current,
  // checked again in the pairing store's turn (after its queue wait).
  if (!ownerAllows(owner)) return;
  const stillWanted = () => ownerAllows(owner);
  if (probe.vaultId !== pairedVaultId) await updateVaultId(pairedVaultId, probe.vaultId, token, stillWanted);
  // v0.30.3: a phone paired before the desktop sent its name learns it here.
  const name = probe.answer?.body?.desktopName;
  if (typeof name === 'string' && name.trim() !== '') await updateDesktopName(name, token, stillWanted);
}

/** v0.37.1 round 10 (ADR-0059): whether the desktop speaks this phone's sync protocol, as the
 *  newest answer about the route in use said (its `/health`, or a 426 since). Review of round
 *  10, finding 1: bound to that route and to when the answer was sent, so a late answer (a probe
 *  of a replaced route, or one sent before a refusal) never reopens the gate. Every request that
 *  reads or writes Vault data is gated on it (`gateOrThrow`). */
let boundCompat: BoundCompat | null = null;

/** The compatibility of the route in use, or null (none read for it: fails closed). */
function compatNow(): SyncCompat | null {
  return compatFor(boundCompat, cached ? routeKey(cached) : null);
}

/**
 * An `ok` probe's answer, once its route is known: believed only when `route` is the route in
 * use and nothing newer about it was believed (`acceptCompat`). Only then is the protocol
 * recorded, the desktop's settings adopted and sent (on the same protocol only), and the
 * Incomplete-mark capability read. A late answer changes nothing.
 */
function adoptProbe(route: Route, probe: ProbeOutcome, owner?: RunOwner): void {
  const a = probe.answer;
  if (!a) return;
  const key = routeKey(route);
  const next = acceptCompat(boundCompat, cached ? routeKey(cached) : null, { route: key, compat: a.compat, sentOrder: a.sentOrder });
  if (!next) {
    syncTrace(`${route.base} /health answer is older than what this phone knows, ignored`);
    return;
  }
  boundCompat = next;
  if (!a.compat.ok) syncTrace(`${route.base} speaks another sync protocol: update the ${a.compat.update}`);
  // v0.31.11 (ADR-0050): the desktop's transcription mode rides the same answer.
  // Not awaited: the probe's caller is a request someone is waiting on. A body that
  // did not parse says nothing about the mode, so nothing is adopted from it.
  // v0.37.1 round 10: nor from, or sent to, a desktop on another protocol: each setting
  // keeps this phone's value (and any pending change) until both match.
  if (a.body && a.compat.ok && !route.localVaultMismatch) {
    // v0.37.2 (review round 2): a sync run's probe adopts only while that run is current (`owner`,
    // checked again inside each store's `learn`, after its hydration wait).
    syncTranscriptionMode(route, a.body, a.modeEpoch, owner);
    // v0.37 (ADR-0058, 2026-12-08): and the Vault's "keep incomplete transcripts after".
    syncPartialAcceptAfter(route, a.body, a.partialEpoch, owner);
    // v0.37.1 (ADR-0060, 2026-12-10): and the script Hindi transcripts are shown in.
    syncHindiScript(route, a.body, a.scriptEpoch, owner);
  }
  // v0.37 (review of 2026-12-09, S4): and whether this desktop knows the Incomplete mark.
  // v0.37.2 (review round 3, S2): a fact about this route, kept with it, like its protocol: the
  // shared answer the route was installed or refreshed with, never another route's.
  if (a.body) partialMark = { route: key, known: desktopTakesPartialMark(a.body) };
}

/** The sync run's first step: find the desktop (a walk, if no route is cached; throws
 *  `DesktopUnreachableError` like any request) and say whether its protocol is this phone's.
 *  No answer read yet fails closed. */
export async function syncCompatibilityNow(bound?: number, owner?: RunOwner): Promise<SyncCompat> {
  const route = await resolveBaseUrl(bound, owner);
  // v0.37.1 round 12: a run bound to a pairing the phone has since left stops here.
  if (!isCurrentPairing(route.generation) || (bound !== undefined && route.generation !== bound)) throw new PairingChangedError();
  if (route.localVaultMismatch) throw new LocalVaultMismatchError();
  return compatFor(boundCompat, routeKey(route)) ?? { ok: false, update: 'desktop' };
}

/** Throws `SyncPausedError`, naming the paired desktop, when `method path` is closed to a pair
 *  on different protocols for `route`. Before anything is sent, so a paused phone changes
 *  nothing anywhere. */
async function gateOrThrow(method: string, path: string, route: Route): Promise<void> {
  if (route.localVaultMismatch) throw new LocalVaultMismatchError();
  if (routeOpenToAnyProtocol(method, path)) return;
  const compat = compatFor(boundCompat, routeKey(route));
  if (compat?.ok) return;
  const name = (await loadPairing().catch(() => null))?.desktopName;
  gateRequest(compat, method, path, name);
}

/** Whether `method` can change the Vault on the desktop. */
function isWrite(method: string): boolean {
  const m = method.toUpperCase();
  return m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE';
}

/** How long a write may lean on the last `/health` read for its route before reading it again.
 *  Replacing the desktop with an older build (an install, then a restart) takes far longer. */
export const WRITE_COMPAT_FRESH_MS = 1000;

/** The last answer a write read about its route (`refreshCompat`), while it said "compatible". */
let writeCheck: { key: string; generation: number; at: number } | null = null;

/**
 * v0.37.1 round 12 (review of round 11, finding 6): read the route's `/health` again before a
 * write, unless a write read it within `WRITE_COMPAT_FRESH_MS`. The answer believed so far can be
 * minutes old, and a desktop rolled back to a build from before ADR-0059 at the same address and
 * token accepts a write with the token alone (it reads no protocol header and sends no 426).
 * Fails closed: no answer drops the route and ends the request like an unreachable desktop, and
 * an answer on another protocol (or none named) pauses sync. Nothing is sent before it returns.
 */
async function refreshCompat(route: Route, owner?: RunOwner): Promise<void> {
  // v0.37.2 (review round 3, S2): a superseded owner's re-read changes nothing — no route drop, no
  // remint, no protocol evidence, no write window — before or after its probe.
  assertOwner(owner);
  if (route.localVaultMismatch) throw new LocalVaultMismatchError();
  const key = routeKey(route);
  const now = Date.now();
  if (writeCheck && writeCheck.key === key && writeCheck.generation === route.generation && now - writeCheck.at < WRITE_COMPAT_FRESH_MS) {
    return;
  }
  writeCheck = null;
  const probe = await probeHealth(route.base, route.token, route.vaultId, route.settingScope, ROUTE_CHECK_TIMEOUT_MS);
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  assertOwner(owner);
  const a = probe.answer;
  if (probe.result !== 'ok' || !a) {
    syncTrace(`${route.base} did not confirm its sync protocol before a write (${probe.result}), route dropped`);
    dropRoute(route);
    throw new DesktopUnreachableError();
  }
  if (probe.vaultId !== route.vaultId) {
    if (isRouteInUse(route) && ownerAllows(owner)) {
      await updateVaultId(route.vaultId, probe.vaultId, route.token, () => ownerAllows(owner));
    }
    throw new PairingChangedError();
  }
  // The answer is about the route in use, so the gate believes it too.
  const next = acceptCompat(boundCompat, cached ? routeKey(cached) : null, { route: key, compat: a.compat, sentOrder: a.sentOrder });
  if (next) boundCompat = next;
  if (!a.compat.ok) {
    syncTrace(`${route.base} now speaks another sync protocol: update the ${a.compat.update}`);
    throw new SyncPausedError(a.compat.update, (await loadPairing().catch(() => null))?.desktopName);
  }
  // Only an answer the gate believed vouches for the next second of writes. One that lost to a
  // newer answer (sent later, possibly a refusal) is no evidence: the gate reads the newer one.
  if (next) writeCheck = { key, generation: route.generation, at: now };
}

/**
 * v0.37.1 round 12 (review of round 11, finding 6): whether a setting may be sent to `base` with
 * `token` now: the route in use for the current pairing, its protocol read again for the write
 * (`refreshCompat`) and still this phone's. Never throws; false leaves the change pending.
 */
async function settingWriteAllowed(route: Route, owner?: RunOwner): Promise<boolean> {
  if (!isRouteInUse(route)) return false;
  try {
    await refreshCompat(route, owner);
  } catch {
    return false;
  }
  return isRouteInUse(route) && compatNow()?.ok === true;
}

/** A 426 naming the protocol mismatch: remember it for `route` (unless something newer about
 *  that route is already known) and throw `SyncPausedError`. Returns normally for any other
 *  answer. A desktop updated (or rolled back) between the probe and this request is the only
 *  way to get here. */
async function pauseOnRefusal(
  status: number,
  body: unknown,
  route: { base: string; token: string },
  sentOrder: number,
): Promise<void> {
  const refused = syncCompatFromRefusal(status, body);
  if (!refused || refused.ok) return;
  const next = acceptCompat(boundCompat, cached ? routeKey(cached) : null, { route: routeKey(route), compat: refused, sentOrder });
  if (next) boundCompat = next;
  syncTrace(`desktop refused this phone's sync protocol: update the ${refused.update}`);
  throw new SyncPausedError(refused.update, (await loadPairing().catch(() => null))?.desktopName);
}

/** v0.37 (review of 2026-12-09, S4): whether the desktop's last `/health` answer served
 *  `partialAcceptAfter`, i.e. it understands and can clear the Incomplete mark. Every route
 *  check re-reads it, so a desktop changed mid-session is followed within a sync run. */
let partialMark: { route: string; known: boolean } | null = null;

/** Whether the route in use said it knows the Incomplete mark. */
function partialMarkOfCachedRoute(): boolean {
  return partialMark !== null && cached !== null && partialMark.route === routeKey(cached) && partialMark.known;
}

/** Whether a push may carry `transcriptBy: 'mobile_partial'` (`pushedTranscriptBy`). Finds the
 *  desktop first (a walk, if no route is cached yet), so the answer is about the desktop the push
 *  goes to; throws `DesktopUnreachableError` like the push itself would. */
export async function desktopTakesPartialMarkNow(owner?: RunOwner): Promise<boolean> {
  await resolveBaseUrl(undefined, owner);
  return partialMarkOfCachedRoute();
}

/** v0.37 (review of 2026-12-09, F1): the same flag for a pull, which has already reached the
 *  desktop through its own requests (no walk here). Read once per pulled row's write. */
export function partialMarkKnownNow(): boolean {
  return partialMarkOfCachedRoute();
}

/** `owner` (v0.37.2, review round 2): the sync run asking, if any. A walk it starts installs the
 *  route for every caller that joins it, but adopts the desktop's identity, LAN address and
 *  settings only while that run is current. */
async function resolveBaseUrl(generation = getCredentialGeneration(), owner?: RunOwner): Promise<Route> {
  // A bound request must still belong to the current pairing before looking for a route.
  // Any re-pair during the walk also makes its answer stale.
  if (!isCurrentPairing(generation)) throw new PairingChangedError();
  if (cached && cached.generation === generation) return cached;
  if (cached) {
    // A route of the previous pairing: never used again, and nothing it learned is believed.
    cached = null;
    boundCompat = null;
    partialMark = null;
  }
  const pairing = await loadPairing();
  if (!isCurrentPairing(generation)) throw new PairingChangedError();
  if (!pairing) throw new Error('not paired');
  // v0.37.2 (review round 4, N1): a run replaced while the pairing was read starts no walk.
  assertOwner(owner);
  // v0.31.1: a walk that just failed is believed for a few seconds (`lib/reachability.ts`),
  // or every request in an offline sync run walks again: ~90 s of "Syncing…" per run.
  // Round 11: keyed by the pairing credential too, so a walk under a new pairing never joins
  // one still running for the previous pairing at the same address.
  const key = `${generation}|${pairingKey(pairing)}`;
  if (stillUnreachable(unreachable, key, Date.now())) throw new DesktopUnreachableError();
  // v0.31.14: a request arriving during a walk waits for it instead of starting its own.
  // v0.37.2 (review round 3, B1; round 4, N1): a walk a superseded run started ends without acting
  // on a 401 (nothing of a superseded run unpairs the phone). A current caller that joined it gets
  // fresh evidence from a walk of its own, which may then act on it — as many times as it keeps
  // joining walks whose starters were replaced (each such walk has ended, so this terminates with
  // the walks in flight).
  for (;;) {
    try {
      return await sharedWalk(key, () => walkTransports(pairing, key, generation, owner));
    } catch (e) {
      if (e instanceof SyncRunSupersededError && ownerAllows(owner) && isCurrentPairing(generation)) continue;
      throw e;
    }
  }
}

type StoredPairing = NonNullable<Awaited<ReturnType<typeof loadPairing>>>;

const sharedWalk = createSharedWalk<Route>();

async function walkTransports(pairing: StoredPairing, key: string, generation: number, owner?: RunOwner): Promise<Route> {
  const started = Date.now();
  syncTrace('walk start');
  try {
    const route = await walkOnce(pairing, key, generation, owner);
    syncTrace(`walk found ${route.base} after ${msSince(started)}`);
    return route;
  } catch (e) {
    syncTrace(`walk failed after ${msSince(started)}: ${String(e)}`);
    throw e;
  }
}

async function walkOnce(pairing: StoredPairing, key: string, generation: number, owner?: RunOwner): Promise<Route> {
  // v0.37.1 round 11 (review of round 10, finding 2): every answer is checked against the
  // pairing the walk began under before anything is done with it. A probe of the previous
  // pairing that answers after a re-pair installs no route, stores nothing, adopts and sends no
  // setting, and never unpairs the new pairing on its 401: the walk ends, nothing sent.
  const settingScope = await getVaultSettingScope(pairing.vaultId);
  if (!isCurrentPairing(generation)) throw new PairingChangedError();
  const install = async (base: string, probe: ProbeOutcome, lanAddr?: string): Promise<Route> => {
    if (!isCurrentPairing(generation)) throw new PairingChangedError();
    const localVaultId = await getDataVaultId();
    if (!isCurrentPairing(generation)) throw new PairingChangedError();
    const localVaultMismatch = localVaultId !== null && localVaultId !== pairing.vaultId;
    // v0.37.2 (review round 2): only while the run that started the walk (if any) is current.
    if (!localVaultMismatch && ownerAllows(owner)) {
      if (lanAddr !== undefined) await updateLanAddr(lanAddr, pairing.token, () => ownerAllows(owner));
      await adoptIdentity(pairing.token, pairing.vaultId, probe, owner);
    }
    if (!isCurrentPairing(generation)) throw new PairingChangedError();
    // v0.37.2 (review round 3, S2): the route carries the Vault id this phone has stored, never one
    // only the desktop has said. A remint is settled by `adoptIdentity` committing it (which also
    // bumps the credential, so this route is never installed under it); when that was skipped (the
    // run that started the walk was replaced) the next current check sees the difference and
    // adopts it, instead of a cached route that already believes it.
    const route = found({
      base,
      token: pairing.token,
      vaultId: pairing.vaultId,
      localVaultMismatch,
      settingScope,
      lanFallbackEnabled: probe.lanFallbackEnabled,
      generation,
    });
    adoptProbe(route, probe, owner);
    return route;
  };
  // v0.21 D13: a 401 from ANY transport is conclusive and must stop the walk. The
  // desktop was found; it rejected us. Continuing to the next address would spend
  // three timeouts to reach the same answer and then report the wrong one.
  const attempts: (string | null)[] = [pairing.tsAddr, pairing.lanAddr];
  for (const addr of attempts) {
    if (!addr) continue;
    const base = `http://${addr}:${pairing.port}`;
    const probe = await probeHealth(base, pairing.token, pairing.vaultId, settingScope);
    if (!isCurrentPairing(generation)) throw new PairingChangedError();
    if (probe.result === 'unauthorized') return unpaired(generation, owner);
    if (probe.result === 'ok') return install(base, probe);
  }

  const rediscovered = await rediscoverViaZeroconf(pairing.vaultId);
  if (!isCurrentPairing(generation)) throw new PairingChangedError();
  if (rediscovered) {
    const base = `http://${rediscovered}:${pairing.port}`;
    const probe = await probeHealth(base, pairing.token, pairing.vaultId, settingScope);
    if (!isCurrentPairing(generation)) throw new PairingChangedError();
    if (probe.result === 'unauthorized') return unpaired(generation, owner);
    if (probe.result === 'ok') return install(base, probe, rediscovered);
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
export async function checkCachedRoute(owner?: RunOwner): Promise<void> {
  const route = cached;
  if (!route || !isCurrentPairing(route.generation) || !ownerAllows(owner)) return;
  const probe = await probeHealth(route.base, route.token, route.vaultId, route.settingScope, ROUTE_CHECK_TIMEOUT_MS);
  // v0.37.2 (review round 2): a sync run's check that answers after a newer run started teaches
  // nothing: not the route's facts, not the desktop's identity, not its settings.
  if (!ownerAllows(owner)) return;
  if (probe.result !== 'ok') syncTrace(`cached route ${route.base} ${probe.result}, dropped`);
  // A walk may have cached a newer route while this probe was out; the answer in hand
  // describes the route it replaced, so it says nothing about the one now cached.
  // v0.37.1 round 11: nor does an answer about a pairing the phone has since left.
  if (cached !== route || !isCurrentPairing(route.generation)) return;
  try {
    if (probe.result === 'ok' && !route.localVaultMismatch) await adoptIdentity(route.token, route.vaultId, probe, owner);
  } catch (e) {
    dropRoute(route);
    syncTrace(`could not save the desktop identity: ${String(e)}`);
    return;
  }
  if (cached !== route || !isCurrentPairing(route.generation) || !ownerAllows(owner)) return;
  const next = afterRouteCheck(route, route.localVaultMismatch ? { ...probe, vaultId: route.vaultId } : probe);
  if (next && next.lanFallbackEnabled !== route.lanFallbackEnabled) {
    syncTrace(`cached route ${route.base} lanFallback now ${next.lanFallbackEnabled}`);
  }
  cached = next;
  // v0.37.1 round 10: the answer is about the route still in use, so it may be believed.
  if (next) adoptProbe(next, probe, owner);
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
function unpaired(generation: number, owner?: RunOwner): never {
  if (!isCurrentPairing(generation)) throw new PairingChangedError();
  // v0.37.2 (review round 3, B1): a superseded run's 401 is not acted on (a successor may have
  // used the credential since); a current caller's still unpairs. Checked again in the pairing
  // store's turn, after any wait there.
  assertOwner(owner);
  if (cached?.generation === generation) cached = null;
  void clearPairing('revoked', generation, () => ownerAllows(owner)).catch((e: unknown) => syncTrace(String(e)));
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
  /** v0.37.1 round 12 (review of round 11, finding 2): the pairing credential this request
   *  belongs to (`getCredentialGeneration`), or undefined for whichever is current when the
   *  route is found. A sync run binds every request to the pairing it started under. */
  bound?: number,
  /** v0.37.2 (review round 2): the sync run this request belongs to, if any. Checked at dispatch,
   *  after every wait before it (the route, the protocol re-read, the gate), and before a resend. */
  owner?: RunOwner,
): Promise<T> {
  assertOwner(owner);
  const route = await resolveBaseUrl(bound, owner);
  const { base, token, vaultId } = route;
  const method = init?.method ?? 'GET';
  // Round 12: a request bound to a previous pairing is never sent under the new one.
  if (bound !== undefined && route.generation !== bound) throw new PairingChangedError();
  // v0.37.1 round 12 (review of round 11, finding 6): a write is sent only after the route's
  // compatibility was read again for it (`freshCompatFor`), so a desktop rolled back to an older
  // build at the same address and token is caught before the write reaches it.
  if (!routeOpenToAnyProtocol(method, path) && isWrite(method)) await refreshCompat(route, owner);
  // v0.37.1 round 10 (ADR-0059): nothing that reads or writes the Vault goes to a desktop on
  // another sync protocol.
  await gateOrThrow(method, path, route);
  // v0.37.1 round 11 (review of round 10, finding 2): nor anything to a previous pairing.
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  // v0.37.2 (review round 2): nor anything of a sync run a newer one replaced.
  assertOwner(owner);
  const headers: Record<string, string> = authHeaders(token);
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
  const sentOrder = nextSendOrder(); // v0.37.1 round 10: for a 426's place (`pauseOnRefusal`)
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
    // v0.37.2 (review round 3, S2): a superseded run's failed send drops no route.
    if (!ownerAllows(owner)) throw new SyncRunSupersededError();
    // v0.31.14: the command channel's own cancel is routine; everything else is traced.
    if (!init?.signal?.aborted) {
      syncTrace(`${init?.method ?? 'GET'} ${path.split('?')[0]} no answer after ${msSince(sentAt)}: ${String(e)}`);
    }
    // v0.27: an abort we asked for is not evidence of anything. The command channel
    // cancels its parked request on every background transition, and treating that as
    // a transport change would drop the resolved base URL — and so buy a fresh
    // `/health` probe walk — every time the app leaves the screen.
    if (!init?.signal?.aborted) {
      dropRoute(route); // force re-resolution (transport may have changed) on the next call
    }
    // v0.31.8: our own limit ran out. Say so, rather than "Aborted", in Last error.
    if (controller?.signal.aborted) {
      throw new Error(`no answer from the desktop within ${Math.round((timeoutMs ?? 0) / 1000)} s`);
    }
    throw e;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  // v0.37.1 round 12 (review of round 11, finding 2): an answer that arrives after a re-pair is
  // about the previous pairing's Vault. Nothing in it is read, retried or handed on: the caller
  // would write it into the new Vault's database.
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  // v0.37.2 (review round 3, B1/S2): nor is an answer to a superseded run acted on: no unpair, no
  // route drop, no resend, no protocol refusal recorded.
  assertOwner(owner);
  // v0.21 D13: the token this device holds is dead. Not retryable, so don't leave it
  // to a caller's error branch — clear the pairing and let `PairingGate` take over.
  if (isTerminalAuthFailure(res.status)) {
    // v0.37.1 round 11: a refusal of the previous pairing's token never unpairs the new one.
    if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
    // v0.30.2: unless a different Vault is the one refusing — then the address has
    // changed hands, not our credential. Drop the route and try again later.
    if (refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), vaultId)) {
      dropRoute(route);
      throw new ApiError(res.status, 'a different Vault answered at this address');
    }
    unpaired(route.generation, owner);
  }
  // v0.31.24: a connection left over from before the desktop restarted phone sync.
  if (retryAfterRestart(res.status, res.headers.get(RESTARTED_HEADER), attempt)) {
    syncTrace(`${init?.method ?? 'GET'} ${path.split('?')[0]} refused by a restarted server, sending again`);
    // Round 12: the resend belongs to the same pairing as the first send, never to one made since.
    return request<T>(path, init, attempt + 1, bound ?? route.generation, owner);
  }
  if (res.status === 409) {
    const current = (await res.json()) as TesseractObject;
    if (!isCurrentPairing(route.generation)) throw new PairingChangedError(); // round 12
    assertOwner(owner); // v0.37.2 (review round 4, N2): the body read is another wait
    throw new ConflictError(current);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
    // v0.37.2 (review round 4, N2): nor is a 426 recorded for a run replaced during the read.
    assertOwner(owner);
    await pauseOnRefusal(res.status, text, route, sentOrder);
    throw new ApiError(res.status, text);
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T;
  }
  const contentType = res.headers.get('content-type') ?? '';
  const answer = contentType.includes('application/json')
    ? ((await res.json()) as T)
    : ((await res.arrayBuffer()) as unknown as T);
  // Round 12: reading the body is another wait, and a re-pair can land in it too.
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  assertOwner(owner); // v0.37.2 (review round 4, N2): and so can the run's replacement
  return answer;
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
  /** v0.37.1 round 12: the pairing this upload belongs to (`request`'s `bound`). */
  bound?: number,
  /** v0.37.2 (review round 2): the sync run it belongs to (`request`'s `owner`). */
  owner?: RunOwner,
): Promise<Attachment> {
  assertOwner(owner);
  const route = await resolveBaseUrl(bound, owner);
  const { base, token, vaultId } = route;
  if (bound !== undefined && route.generation !== bound) throw new PairingChangedError(); // round 12
  await refreshCompat(route, owner); // v0.37.1 round 12 (review of round 11, finding 6)
  await gateOrThrow('PUT', `/attachments/${id}`, route); // v0.37.1 round 10 (ADR-0059)
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError(); // round 11
  const file = new File(localPath);
  // Said here rather than by the native call: a file that is gone is not a network
  // failure, and the catch below would drop a working route for it.
  if (!file.exists) throw new Error('the file is no longer on this phone');
  const { url, headers } = attachmentUploadRequest(base, token, { id, objectId, mimeType });
  let answer: UploadResult;
  const sentAt = Date.now();
  syncTrace(`upload ${id} start (${file.size ?? '?'} bytes)`);
  const sentOrder = nextSendOrder();
  onTransferStart?.();
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  // v0.37.2 (review round 2): the native upload starts only for a current run.
  assertOwner(owner);
  try {
    answer = await file.upload(url, {
      httpMethod: 'PUT',
      uploadType: UploadType.BINARY_CONTENT,
      headers,
      // iOS defaults to a background session, which waits for a lost desktop to come back (for
      // days) instead of failing, and would hold the whole sync run. This one gives up after 60 s
      // without progress, as Android does.
      ...(Platform.OS === 'ios' ? { sessionType: 'foreground' as const } : {}),
    });
  } catch (e) {
    syncTrace(`upload ${id} failed after ${msSince(sentAt)}: ${String(e)}`);
    if (!ownerAllows(owner)) throw new SyncRunSupersededError(); // v0.37.2 (review round 3)
    // No answer, or the connection broke part-way. A desktop that refuses the token
    // can also end here: it answers 401 and closes while the file is still being
    // written. The walk this forces asks `/health` and unpairs then.
    dropRoute(route);
    throw e;
  }
  syncTrace(`upload ${id} answered ${answer.status} after ${msSince(sentAt)}`);
  // v0.37.1 round 12 (review of round 11, finding 2): an answer after a re-pair is not handed on.
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
  assertOwner(owner); // v0.37.2 (review round 3): nor one to a superseded run
  const outcome = uploadOutcome(answer, vaultId);
  switch (outcome.kind) {
    case 'ok':
      return outcome.attachment;
    case 'unauthorized':
      return unpaired(route.generation, owner);
    case 'unreachable':
      dropRoute(route);
      throw new ApiError(outcome.status, 'a different Vault answered at this address');
    case 'error':
      await pauseOnRefusal(outcome.status, outcome.body, route, sentOrder);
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
async function downloadAttachment(id: string, dest: File, bound?: number, owner?: RunOwner): Promise<void> {
  assertOwner(owner);
  const route = await resolveBaseUrl(bound, owner);
  const { base, token } = route;
  if (bound !== undefined && route.generation !== bound) throw new PairingChangedError(); // round 12
  await gateOrThrow('GET', `/attachments/${id}`, route); // v0.37.1 round 10 (ADR-0059)
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError(); // round 11
  const { url, headers } = attachmentDownloadRequest(base, token, id);
  const sentAt = Date.now();
  assertOwner(owner); // v0.37.2 (review round 2)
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
    if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
    if (!ownerAllows(owner)) throw new SyncRunSupersededError(); // v0.37.2 (review round 3)
    syncTrace(`download ${id} failed after ${msSince(sentAt)}: ${String(e)}`);
    const failure = downloadFailure(e);
    if (failure.kind === 'error') {
      // v0.37.1 round 10: a 426 here carries no body to read; dropping the route makes the next
      // request probe again, which learns the protocol and pauses.
      if (failure.status === 426) dropRoute(route);
      throw new ApiError(failure.status, 'the desktop did not send the file');
    }
    dropRoute(route);
    if (failure.kind === 'no-answer') throw e;
    // A 401, and the download reports no headers to say which Vault sent it. The walk's
    // `/health` probe reads them: it unpairs (and throws) if our own Vault refused us.
    await resolveBaseUrl(undefined, owner);
    throw new ApiError(401, 'a different Vault answered at this address');
  }
  if (!isCurrentPairing(route.generation)) throw new PairingChangedError();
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
export async function disconnectSelf(generation = getCredentialGeneration(), timeoutMs = 8000): Promise<{ status: number } | null> {
  if (!isCurrentPairing(generation)) return null;
  let route: Route;
  try {
    route = await resolveBaseUrl(generation);
  } catch (e) {
    return e instanceof UnauthorizedError ? { status: 401 } : null;
  }
  if (route.generation !== generation || !isCurrentPairing(generation)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${route.base}/devices/me`, {
      method: 'DELETE',
      headers: authHeaders(route.token),
      signal: controller.signal,
    });
    if (!isCurrentPairing(generation)) return null;
    if (res.status === 401 && refusedByAnotherVault(res.headers.get(VAULT_ID_HEADER), route.vaultId)) {
      dropRoute(route);
      return null;
    }
    return { status: res.status };
  } catch {
    dropRoute(route);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether anything answers at `base`; a refusal counts. Sends no code and no token. */
async function answersAt(base: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROUTE_CHECK_TIMEOUT_MS);
  try {
    await fetch(`${base}/health`, { signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairWithDesktop(
  addr: string,
  port: number,
  body: PairRequest,
): Promise<PairResponse> {
  if (Platform.OS === 'ios' && !isTailscaleAddress(addr)) {
    const base = `http://${addr}:${port}`;
    if (!(await waitForLocalNetwork(() => answersAt(base)))) throw new ApiError(NO_LOCAL_NETWORK_STATUS, null);
  }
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

/** Release a newly issued token when the phone rejected the Vault change before committing it. */
export async function revokeUncommittedPairing(addr: string, port: number, token: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROUTE_CHECK_TIMEOUT_MS);
  try {
    await fetch(`http://${addr}:${port}/devices/me`, {
      method: 'DELETE',
      headers: authHeaders(token),
      signal: controller.signal,
    });
  } catch {
    // The phone can still ask for a new code if the desktop can no longer be reached.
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
export async function historyRouteGate(generation: number): Promise<HistoryFailure | null> {
  let resolved: { lanFallbackEnabled: boolean } | null;
  try {
    resolved = await resolveBaseUrl(generation);
  } catch {
    resolved = null;
  }
  return historyGate(isCredentialCurrent(generation) ? resolved : null);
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
export function fetchNoteVersions(objectId: string, generation: number): Promise<HistoryOutcome<ObjectVersionSummary[]>> {
  return loadHistory(
    () => request<ObjectVersionsResponse>(objectVersionsPath(objectId), undefined, 0, generation),
    parseVersionList,
    historyFailureOfRequestError,
    () => historyRouteGate(generation),
  );
}

/** v0.35: one version with its body. A page's time limit (30 s), as a body can be
 *  long and a cold desktop slow. Never throws. */
export function fetchNoteVersion(
  objectId: string,
  versionId: string,
  generation: number,
): Promise<HistoryOutcome<ObjectVersionResponse>> {
  return loadHistory(
    () => request<ObjectVersionResponse>(objectVersionPath(objectId, versionId), { timeoutMs: PAGE_TIMEOUT_MS }, 0, generation),
    parseVersion,
    historyFailureOfRequestError,
    () => historyRouteGate(generation),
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
  generation: number,
): Promise<RestoreCallResult> {
  const outcome = await loadHistory<TesseractObject | RestoreConflict>(
    () =>
      request<ObjectVersionRestoreResponse>(objectVersionRestorePath(objectId, versionId), {
        method: 'POST',
        body: { modifiedAt } satisfies ObjectVersionRestoreRequest,
        timeoutMs: PAGE_TIMEOUT_MS,
      }, 0, generation).catch((e: unknown) => {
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
    () => historyRouteGate(generation),
  );
  if (!outcome.ok) return { kind: 'failed', reason: outcome.reason };
  if (outcome.value instanceof RestoreConflict) return { kind: 'conflict', current: outcome.value.current };
  return { kind: 'ok', object: outcome.value };
}

/**
 * The desktop's routes. v0.37.1 round 12 (review of round 11, finding 2): `bound`, when given, ties
 * every request to one pairing credential (`getCredentialGeneration`): a request made after the
 * phone re-paired is refused before it is sent (`PairingChangedError`) instead of carrying the
 * previous pairing's data to the new desktop. A sync run uses `apiForPairing` with the pairing it
 * started under; everything else uses `api`, bound per request to the pairing current when its
 * route is found.
 */
function makeApi(bound?: number, owner?: RunOwner) {
  const req = <T>(path: string, init?: Parameters<typeof request>[1]) => request<T>(path, init, 0, bound, owner);
  return {
    health: () => req<HealthResponse>('/health'),

    // v0.20.2 (ADR-0028): `sinceId` is the composite cursor's tiebreaker — omitted on
    // the first page of a run, then echoed from the previous page's `nextCursorId`.
    listObjectsSince: (since: number, sinceId = '', limit = 500) =>
      req<ObjectsPage>(
        `/objects?since=${since}&sinceId=${encodeURIComponent(sinceId)}&limit=${limit}`,
        { timeoutMs: PAGE_TIMEOUT_MS },
      ),
    pushObject: (obj: IncomingObject) => req<TesseractObject>('/objects', { method: 'POST', body: obj }),
    patchObject: (id: string, patch: PatchRequest) =>
      req<TesseractObject>(`/objects/${id}`, { method: 'PATCH', body: patch }),

    listCollections: () => req<Collection[]>('/collections'),

    listInsights: () => req<Insight[]>('/insights?status=pending'),

    listTombstonesSince: (since: number) =>
      req<Tombstone[]>(`/tombstones?since=${since}`, { timeoutMs: PAGE_TIMEOUT_MS }),

    listAttachments: (objectId: string) => req<Attachment[]>(`/objects/${objectId}/attachments`),
    // v0.31.12: both take a file, never bytes. An attachment is not read into memory to
    // move it (`uploadAttachment`, `downloadAttachment`); neither transfer has a time limit.
    downloadAttachment: (id: string, dest: File) => downloadAttachment(id, dest, bound, owner),
    putAttachment: (
      id: string,
      objectId: string,
      localPath: string,
      mimeType: string | null,
      onTransferStart?: () => void,
    ) => uploadAttachment(id, objectId, localPath, mimeType, onTransferStart, bound, owner),

    // v0.31.8: no limit — the desktop's Sync can take minutes (unused by the app today).
    runSync: () => req<unknown>('/sync/run', { method: 'POST', timeoutMs: null }),

    // v0.11 D11 amendment (never in v0.10's original contract — see
    // docs/records/KNOWN_ISSUES.md §v0.10/§v0.11).
    listTags: () => req<Tag[]>('/tags'),
    // v0.37.1 round 3: personal romanizations (a small table, read whole each sync).
    listRomanizeOverrides: () => req<RomanizeOverridesBody>('/romanize-overrides'),
    putRomanizeOverrides: (body: RomanizeOverridesBody) =>
      req<RomanizeOverridesBody>('/romanize-overrides', { method: 'PUT', body }),
    listObjectTags: (objectId: string) => req<Tag[]>(`/objects/${objectId}/tags`),
    addTag: (objectId: string, name: string) =>
      req<Tag>(`/objects/${objectId}/tags`, { method: 'POST', body: { name } satisfies AddTagRequest }),
    removeTag: (objectId: string, tagId: string) =>
      req<void>(`/objects/${objectId}/tags/${tagId}`, { method: 'DELETE' }),
    listRelationships: (objectId: string) => req<RelationshipList>(`/objects/${objectId}/relationships`),

    // v0.27 (ADR-0042). `sendSyncReport` is how the desktop learns anything true about
    // this phone's queue; `pollCommands` is the parked long-poll that gives a desktop
    // "Sync now" somewhere to land. Both are about the *device*, not the Vault.
    sendSyncReport: (body: SyncReportRequest) =>
      req<void>('/devices/me/sync-report', { method: 'POST', body }),
    pollCommands: (signal: AbortSignal) =>
      req<DeviceCommandsResponse>('/devices/me/commands', { signal }),
  };
}

export const api = makeApi();

/** `api`, bound to the pairing credential `generation` (see `makeApi`), and v0.37.2 (review
 *  round 2) to the sync run `owner` when a run asks: nothing is sent, and no probe it sends adopts
 *  anything, once a newer run replaced it. */
export function apiForPairing(generation: number, owner?: RunOwner): ReturnType<typeof makeApi> {
  return makeApi(generation, owner);
}

export type { Relationship };
