// v0.32 Stage A (ADR-0055): the JS face of the Rust iroh transport.
//
// `requireOptionalNativeModule`, like the other two local modules: jest has no native
// modules at all, and every normal build compiles the stub module, whose
// `isAvailable()` is false (see `android/build.gradle`). Callers ask `isIrohAvailable()`
// before anything else and keep the TCP path when it says no.
//
// This file is only the bridge. Which requests go over iroh, and how an answer becomes
// a `Response`, is decided in `src/lib/iroh-route.ts` and `src/api/iroh-fetch.ts`.

import { Platform } from 'react-native';
import { NativeModule, requireOptionalNativeModule } from 'expo';

/** The desktop to dial: its EndpointId (the QR's `irohId`) and address hints. */
export interface IrohPeer {
  id: string;
  addrs: string[];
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
  /** The desktop's key was never reached; nothing of the request was sent. */
  handshake: 'ERR_IROH_HANDSHAKE',
  timeout: 'ERR_IROH_TIMEOUT',
  stalled: 'ERR_IROH_STALLED',
  cancelled: 'ERR_IROH_CANCELLED',
  notStarted: 'ERR_IROH_NOT_STARTED',
  /** `start` got a key other than the one the running endpoint was bound with. */
  identity: 'ERR_IROH_IDENTITY',
} as const;

declare class IrohTransportNativeModule extends NativeModule {
  isAvailable(): boolean;
  generateSecretKey(): Promise<string>;
  start(secretKeyHex: string, dnsNameservers: string[]): Promise<IrohStarted>;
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

/** True only in a build made with `EXPO_PUBLIC_IROH_PROTO=1` and the Rust library in it. */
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
  generateSecretKey: () => required().generateSecretKey(),
  start: (secretKeyHex: string, dnsNameservers: string[] = []) =>
    required().start(secretKeyHex, dnsNameservers),
  status: (): IrohStatus => (native && isIrohAvailable() ? native.status() : { running: false }),
  request: (call: IrohCall) => required().request(call),
  uploadFromFile: (call: IrohCall) => required().uploadFromFile(call),
  downloadToFile: (call: IrohCall) => required().downloadToFile(call),
  /**
   * An id for the next call, from Rust's process-wide counter: a reloaded JS runtime
   * (an OTA update, a dev reload) must not reuse the id of a call still running from
   * before. Synchronous, and needs the library loaded (`start` first).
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
