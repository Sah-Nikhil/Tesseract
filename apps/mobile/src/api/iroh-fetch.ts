// v0.32 Stage A (ADR-0055): `fetch`, `File.upload` and `File.downloadFileAsync`, over iroh.
//
// `api/client.ts` calls these in place of the three native HTTP calls when the route is
// an iroh one (`lib/iroh-route.ts`). Each keeps the shape of what it replaces, so the
// call sites change by one line and every answer is read by the code that reads it
// today: `irohFetch` resolves to a real `Response`, an upload answers like
// `File.upload`, and a failed download throws the sentence `File.downloadFileAsync` does.
//
// The endpoint starts lazily on the first call, here rather than at launch: nothing
// heavy runs before the splash ends (apps/mobile/CLAUDE.md), and the headless share
// task reaches this through its sync with no screen mounted at all.

import * as SecureStore from 'expo-secure-store';
import { iroh, IROH_ERRORS, type IrohAnswer, type IrohPeer } from '@modules/iroh-transport';

import { downloadStatusError, headerRecord, identityAction, IrohIdentityLostError, routeTrace } from '@/lib/iroh-route';
import type { UploadAnswer } from '@/lib/attachment-transfer';

import { msSince, syncTrace } from './sync-trace';

/**
 * The phone's iroh identity seed, hex. Stage A only: Stage B wraps it with a
 * non-exportable Android Keystore key and never lets it reach JS (ADR-0055). It is
 * minted only while a pairing is being claimed; losing it afterwards ends the pairing
 * (`identityAction`) instead of quietly giving the phone a new EndpointId.
 */
const SECRET_KEY = 'tesseract.irohSecret';

let starting: Promise<void> | null = null;

/**
 * Bind the process's endpoint once. A failed start is retried by the next call.
 *
 * `claimingPairing` is true only for `pairWithDesktop`: that is the one call allowed to
 * create the phone's key. Every other call finding no key rejects with
 * `IrohIdentityLostError`, which `api/client.ts` turns into an `identity-reset` unpair.
 */
export function ensureIrohStarted(claimingPairing = false): Promise<void> {
  starting ??= (async () => {
    const began = Date.now();
    let secret = await SecureStore.getItemAsync(SECRET_KEY);
    const action = identityAction(secret, claimingPairing);
    if (action === 'lost') {
      syncTrace('iroh: no phone key in SecureStore although a pairing uses iroh; it must be paired again');
      throw new IrohIdentityLostError();
    }
    if (action === 'mint' || secret === null) {
      secret = await iroh.generateSecretKey();
      await SecureStore.setItemAsync(SECRET_KEY, secret);
    }
    // `ERR_IROH_IDENTITY` here means the endpoint this process already runs was bound
    // with another key (a JS reload after the stored key changed): only a restart fixes it.
    const started = await iroh.start(secret);
    syncTrace(
      `iroh: endpoint ${started.nodeId.slice(0, 10)}… ` +
        (started.alreadyRunning
          ? 'already running'
          : `up after ${msSince(began)} (library ${started.loadMs} ms, bind ${started.bindMs} ms)`),
    );
  })().catch((e: unknown) => {
    starting = null;
    syncTrace(`iroh: endpoint failed to start: ${String(e)}`);
    throw e;
  });
  return starting;
}

/** The route key last reported, so the trace says when it changes, not on every request. */
let lastRoute = '';

/**
 * Trace the route when it changes (`routeTrace`). The kind comes from the bytes each
 * kind of path carried during the exchange (Rust's `kind_from_bytes`), so `relay` no
 * longer shows just because a relay path was open; the direct side is the desktop's
 * candidate set, not the one socket the bytes used.
 */
function traceRoute(peer: IrohPeer, answer: IrohAnswer): void {
  const { key, line } = routeTrace(lastRoute, peer.id, answer.route);
  lastRoute = key;
  if (line !== null) syncTrace(line);
}

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

function errorCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

/**
 * `fetch(base + path, init)` over iroh. An abort from `init.signal` cancels the native
 * call and rejects with an `AbortError`, as `fetch` does, so the callers' own
 * "did we abort this?" checks work unchanged.
 */
export async function irohFetch(peer: IrohPeer, path: string, init: RequestInit = {}): Promise<Response> {
  const signal = init.signal ?? undefined;
  if (signal?.aborted) throw abortError();
  await ensureIrohStarted();
  // The id comes from Rust before the call is handed over, and the listener is in place
  // before the abort check below, so there is no moment where an abort finds nothing to
  // cancel: a cancel that reaches Rust before the call does is remembered there, and the
  // call is refused on arrival (`spawn_registered`). An abort during a cold start is
  // caught by the check itself.
  const requestId = iroh.newRequestId();
  // `fetch` rejects the moment its signal aborts, whatever the socket is doing. So does
  // this: the native call is cancelled, and the caller doesn't wait for it to say so.
  let rejectAborted: (e: Error) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  const onAbort = () => {
    iroh.cancel(requestId);
    rejectAborted(abortError());
  };
  signal?.addEventListener('abort', onAbort);
  try {
    if (signal?.aborted) throw abortError();
    const call = iroh.request({
      requestId,
      peer,
      method: init.method ?? 'GET',
      path,
      headers: headerRecord(init.headers),
      body: typeof init.body === 'string' ? init.body : null,
      timeoutMs: null,
    });
    const answer = await Promise.race([call, aborted]);
    traceRoute(peer, answer);
    // 204 and 304 may not carry a body; an empty string is "no body" for every status.
    return new Response(answer.body === '' ? null : answer.body, {
      status: answer.status,
      headers: answer.headers,
    });
  } catch (e) {
    if (signal?.aborted || errorCode(e) === IROH_ERRORS.cancelled) throw abortError();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** `File.upload` over iroh: the file streams from disk in Rust. Answers every status. */
export async function irohUpload(
  peer: IrohPeer,
  path: string,
  headers: Record<string, string>,
  filePath: string,
): Promise<UploadAnswer> {
  await ensureIrohStarted();
  const answer = await iroh.uploadFromFile({
    requestId: iroh.newRequestId(),
    peer,
    method: 'PUT',
    path,
    headers,
    filePath,
    timeoutMs: null,
  });
  traceRoute(peer, answer);
  return { status: answer.status, headers: Object.fromEntries(answer.headers), body: answer.body };
}

/**
 * `File.downloadFileAsync` over iroh: a 2xx body streams to `destPath` in Rust. A
 * non-2xx rejects with expo-file-system's own sentence (`downloadStatusError`).
 */
export async function irohDownload(
  peer: IrohPeer,
  path: string,
  headers: Record<string, string>,
  destPath: string,
): Promise<void> {
  await ensureIrohStarted();
  const answer = await iroh.downloadToFile({
    requestId: iroh.newRequestId(),
    peer,
    method: 'GET',
    path,
    headers,
    filePath: destPath,
    timeoutMs: null,
  });
  traceRoute(peer, answer);
  if (answer.status < 200 || answer.status >= 300) throw downloadStatusError(answer.status);
}

let wrongKeyProbed = false;

/**
 * Gate A3's negative half, once per process after the first route over iroh is found:
 * dial one direct socket the desktop has open right now (a relay path open beside it
 * doesn't matter), expecting a freshly made key, with no relay and no other address.
 * The line starts `A3 pass` only when the phone's TLS refused the key that socket
 * presented; anything else (no open direct path, a
 * different TLS alert, a network error, a timeout) is `A3 inconclusive: <why>`, and a
 * completed connection is `A3 FAIL`. The line names the socket. Background; never throws.
 */
export function probeWrongKeyOnce(peer: IrohPeer): void {
  if (wrongKeyProbed) return;
  wrongKeyProbed = true;
  void iroh
    .probeWrongKey(peer, 10_000)
    .then((outcome) => syncTrace(`iroh: A3 wrong-key probe: ${outcome}`))
    .catch((e: unknown) => syncTrace(`iroh: A3 wrong-key probe: A3 inconclusive: the probe could not run: ${String(e)}`));
}
