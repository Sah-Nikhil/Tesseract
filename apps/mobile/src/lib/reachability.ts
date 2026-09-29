// v0.31.1: how long "the desktop is unreachable" is believed before the next request
// walks the transports again. Pure, for jest; `api/client.ts` holds the state.
//
// A sync run makes one request per pushed item, then tags, Collections and the pull.
// Offline, each one re-walked Tailscale, the LAN address and a 5 s mDNS scan before
// failing, so the 2026-09-29 phone spent ~90 s per attempt on "Syncing…" (nine walks,
// nine identical errors) and the dot read blue for most of the time it was offline.
// With this, the first request walks, the rest of the run fails at once, and the run
// ends in about one walk's time with one clear error.

/** Short, so a desktop that comes back is found by the next run (every 60 s) and the
 *  command channel's 15 s reconnect is barely delayed. */
export const UNREACHABLE_HOLD_MS = 10_000;

export interface UnreachableMark {
  /** Which pairing the walk failed for — a new pairing must not inherit the verdict. */
  key: string;
  at: number;
}

export function pairingKey(p: { tsAddr: string | null; lanAddr: string | null; port: number; vaultId: string }): string {
  return `${p.tsAddr ?? ''}|${p.lanAddr ?? ''}|${p.port}|${p.vaultId}`;
}

export function stillUnreachable(mark: UnreachableMark | null, key: string, now: number): boolean {
  return mark !== null && mark.key === key && now - mark.at < UNREACHABLE_HOLD_MS;
}
