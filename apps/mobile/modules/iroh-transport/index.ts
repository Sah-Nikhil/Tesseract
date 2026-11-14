// v0.32 (ADR-0055): the JS face of the Rust iroh transport, the phone's only transport
// to the desktop.
//
// `requireOptionalNativeModule`, like the other two local modules: jest has no native
// modules at all, so `isIrohAvailable()` is false there. A real Android build always
// has the module (see `android/build.gradle`).
//
// The Device Key (plan D9) is created and kept on the native side, wrapped by an
// Android Keystore key; JS only ever sees its public id and short code (`deviceKey`).
// Every call starts the process's endpoint on demand and the endpoint stops after 5
// minutes idle (plan D10); `start` is an optional warm-up.
//
// This file is only the bridge. Which requests go over iroh, and how an answer becomes
// a `Response`, is decided in `src/lib/iroh-route.ts` and `src/api/iroh-fetch.ts`.

import { Platform } from 'react-native';
import { NativeModule, requireOptionalNativeModule } from 'expo';

/** The desktop to dial: its EndpointId (the pairing's `desktopEndpointId`), its home
 *  relay URL if the pairing has one, and direct address hints (`ip:port`). */
export interface IrohPeer {
  id: string;
  addrs: string[];
  relayUrl?: string | null;
}

export interface IrohCall {
  /** From `newRequestId()`, unique for the life of the process; `cancel(requestId)`
   *  stops the call, even one that has not reached the native side yet. */
  requestId: number;
  peer: IrohPeer;
  method: string;
  /** Path and query, starting with `/`. */
  path: string;
  headers: Record<string, string>;
  /** A small text body (JSON). Files go through `uploadFromFile`. */
  body?: string | null;
  /** Upload source or download destination: a path or a `file://` URI. */
  filePath?: string;
  /** Native limit on the whole call; null or 0 for none. */
  timeoutMs?: number | null;
}

export interface IrohRoute {
  /** `direct`, `relay`, `mixed` or `unknown`. For an exchange, from the bytes each kind
   *  of path carried while it ran (95% or more on one names it); for `peerRoute`, the
   *  paths open right now. */
  kind: string;
  /** For an exchange: the desktop's direct candidates, `ip:port` joined with `,`
   *  (`direct`, `mixed`), or the relay URL (`relay`). The candidates are every direct
   *  address open while it ran, not the socket that carried the bytes. For `peerRoute`,
   *  the one open path it reports. A library built before 2026-10-18 sent one address. */
  addr: string | null;
  rttMs: number | null;
  /** The log's text after `via`, e.g. `direct candidates [192.168.1.4:57078]` or
   *  `mixed (direct candidates [192.168.1.4:57078] 600 B, relay <url> 400 B)`.
   *  Optional: a library built before it existed sends none. */
  label?: string;
  /** Endpoint-wide UDP payload bytes on direct paths and through the relay during the
   *  exchange; null from `peerRoute`. */
  directBytes?: number | null;
  relayBytes?: number | null;
  /** Other exchanges that overlapped this one, whose bytes the counts include. */
  shared?: number | null;
  /** The exchange's number in this process, as `#N` on its native log lines; null from
   *  `peerRoute`. */
  seq?: number | null;
}

export interface IrohAnswer {
  status: number;
  /** `[name, value]` pairs, as the desktop sent them. */
  headers: [string, string][];
  /** The body as text; empty after a successful `downloadToFile`. */
  body: string;
  bytes: number;
  elapsedMs: number;
  route: IrohRoute;
}

/** This phone's Device Key as the desktop sees it. */
export interface IrohDeviceKey {
  /** The key's EndpointId (iroh's display form). */
  endpointId: string;
  /** The first 8 characters of `endpointId`, uppercased: shown on the pairing screen
   *  and in the desktop's approval dialog so the user can compare them (plan D5). */
  shortCode: string;
}

export interface IrohStarted {
  nodeId: string;
  bindMs: number;
  loadMs: number;
  alreadyRunning: boolean;
}

export interface IrohStatus {
  running: boolean;
  nodeId?: string | null;
  homeRelay?: string | null;
  directAddrs?: string[];
}

/** Rejection codes the native side uses (`IrohTransportModule.kt`). */
export const IROH_ERRORS = {
  /** The desktop could not be reached (no route, no answer); nothing of the request
   *  was sent. */
  handshake: 'ERR_IROH_HANDSHAKE',
  /** The peer at a desktop address holds another key than the paired desktop's;
   *  nothing of the request was sent (plan D11). */
  wrongKey: 'ERR_IROH_WRONG_KEY',
  /** The desktop refused this phone's key at the handshake (close code 0x7401): not
   *  paired, or revoked. Treat it like a 401. */
  notPaired: 'ERR_IROH_NOT_PAIRED',
  timeout: 'ERR_IROH_TIMEOUT',
  stalled: 'ERR_IROH_STALLED',
  cancelled: 'ERR_IROH_CANCELLED',
  notStarted: 'ERR_IROH_NOT_STARTED',
} as const;

declare class IrohTransportNativeModule extends NativeModule {
  isAvailable(): boolean;
  deviceKey(): Promise<IrohDeviceKey>;
  start(dnsNameservers: string[]): Promise<IrohStarted>;
  status(): IrohStatus;
  request(call: IrohCall): Promise<IrohAnswer>;
  uploadFromFile(call: IrohCall): Promise<IrohAnswer>;
  downloadToFile(call: IrohCall): Promise<IrohAnswer>;
  newRequestId(): number;
  cancel(requestId: number): boolean;
  networkChange(): Promise<void>;
  peerRoute(peerId: string): Promise<IrohRoute>;
  probeWrongKey(peer: IrohPeer, timeoutMs: number): Promise<string>;
}

const native =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<IrohTransportNativeModule>('IrohTransport')
    : null;

/** True in every Android build; false under jest and on other platforms. */
export function isIrohAvailable(): boolean {
  try {
    return native?.isAvailable() ?? false;
  } catch {
    return false;
  }
}

function required(): IrohTransportNativeModule {
  if (!native || !isIrohAvailable()) throw new Error('the iroh transport is not in this build');
  return native;
}

export const iroh = {
  /** The Device Key's public half; creates the key on the first call, stable after. */
  deviceKey: (): Promise<IrohDeviceKey> => required().deviceKey(),
  /**
   * Optional warm-up: bind the endpoint now instead of on the first request.
   * `dnsNameservers` (plain IPs) replaces the DNS servers used from the next bind on;
   * omitted or empty keeps the current ones (at first, the system resolver).
   */
  start: (opts?: { dnsNameservers?: string[] }): Promise<IrohStarted> =>
    required().start(opts?.dnsNameservers ?? []),
  status: (): IrohStatus => (native && isIrohAvailable() ? native.status() : { running: false }),
  request: (call: IrohCall) => required().request(call),
  uploadFromFile: (call: IrohCall) => required().uploadFromFile(call),
  downloadToFile: (call: IrohCall) => required().downloadToFile(call),
  /**
   * An id for the next call, from Rust's process-wide counter: a reloaded JS runtime
   * (a dev reload) must not reuse the id of a call still running from before.
   * Synchronous; the first call loads the native library.
   */
  newRequestId: (): number => required().newRequestId(),
  /**
   * `true` if the call was running and is now stopped. `false` if it had not reached
   * the native side yet, in which case Rust remembers the cancel and refuses the call
   * when it arrives, or if it had already finished.
   */
  cancel: (requestId: number): boolean => (native && isIrohAvailable() ? native.cancel(requestId) : false),
  networkChange: () => required().networkChange(),
  peerRoute: (peerId: string) => required().peerRoute(peerId),
  probeWrongKey: (peer: IrohPeer, timeoutMs: number) => required().probeWrongKey(peer, timeoutMs),
};
