// v0.30.2 — what `PairingGate` decides, as pure functions so jest can reach them
// (`pairing-store.ts` imports expo-secure-store; `pairing-gate.tsx` imports
// expo-router). The `moldParse.ts` split again.

/**
 * What the app knows about its pairing, synchronously.
 *
 * `paired` is `null` only until the first SecureStore read of the session; after that it
 * is always a boolean, updated in the same tick as the write that changed it. That is
 * the fix: the gate used to learn about a `savePairing` by re-reading SecureStore
 * *asynchronously*, and in the gap `pairing.tsx` had already navigated to the tabs —
 * so the gate, still believing "unpaired", swapped the navigator out for a redirect.
 * The navigator remounted with nothing to show and the phone sat on Android's bare
 * `#303030` window until the app was restarted. Seen on every pairing, 2026-09-24.
 *
 * `wasPaired` is sticky for the session: once true it stays true, so the pairing screen
 * can say "this device was revoked" instead of presenting a bare camera.
 */
export interface PairingSnapshot {
  paired: boolean | null;
  wasPaired: boolean;
  /**
   * v0.30.3: why the last unpair happened, so the pairing screen says the right thing.
   * `revoked` covers everything the phone did not choose (the desktop revoked it, a
   * token that no longer resolves); `disconnected` is this phone's own Disconnect;
   * `upgraded` means a v1 pairing lacks the desktop key required by the encrypted
   * transport and must be replaced with a v2 pairing.
   * `null` while paired, and before any unpair this session.
   */
  reason: UnpairReason | null;
}

export type UnpairReason = 'revoked' | 'disconnected' | 'upgraded';

export const INITIAL_PAIRING_SNAPSHOT: PairingSnapshot = {
  paired: null,
  wasPaired: false,
  reason: null,
};

/**
 * The snapshot after learning `paired`. Returns `prev` itself when nothing changed, which
 * is what `useSyncExternalStore` needs: a new object on every call would re-render the
 * gate on every token refresh, and an unchanged one must compare equal.
 */
export function nextPairingSnapshot(
  prev: PairingSnapshot,
  paired: boolean,
  reason: UnpairReason = 'revoked',
): PairingSnapshot {
  const wasPaired = prev.wasPaired || paired || reason === 'upgraded';
  // Only an unpair of a phone that *was* paired has a reason; a first read that finds
  // nothing stored is a fresh install, which the pairing screen greets without one.
  const nextReason = paired || !wasPaired ? null : reason;
  if (prev.paired === paired && prev.wasPaired === wasPaired && prev.reason === nextReason) {
    return prev;
  }
  return { paired, wasPaired, reason: nextReason };
}

/**
 * Where the gate must send the app, or `null` to leave it where it is.
 *
 * Unknown is `null` on purpose: the gate shows its spinner until the first read lands,
 * and redirecting on a guess is the bug this module exists to remove. The target is a
 * string so it can sit in an effect's dependency list and compare by value.
 */
export function pairingRedirect(snapshot: PairingSnapshot, pathname: string): string | null {
  if (snapshot.paired !== false) return null;
  if (pathname === '/pairing') return null;
  return snapshot.reason ? `/pairing?reason=${snapshot.reason}` : '/pairing';
}

// --- v0.30.3: the phone's own Disconnect -----------------------------------------

/**
 * What a `DELETE /devices/me` came back with, or `null` for no answer at all (no route,
 * desktop asleep, off Tailscale, our timeout).
 *
 *   - `done` — 2xx, or **401**: a desktop that refuses the token has already revoked
 *     this phone, which is exactly the state being asked for.
 *   - `outdated` — 404/405: a desktop older than v0.30.3 answered but has no such
 *     route, so it cannot be told. Worded differently from unreachable, because
 *     "open the desktop and try again" would not help.
 *   - `unreachable` — no answer, or a 5xx: the desktop could not record it.
 */
/** v0.31.1: a pairing just went from absent to present — a fresh pair or a re-pair,
 *  not the launch-time read (`null` → paired), which has its own sync. After a re-pair
 *  the Stream kept the old session's "Sync failed" for up to a minute, until the next
 *  interval sync; the trigger runs one at once when this says so. */
export function justPaired(prev: boolean | null, next: boolean | null): boolean {
  return prev === false && next === true;
}

export type DisconnectOutcome = 'done' | 'outdated' | 'unreachable' | 'wrong-key' | 'another-vault';

export function disconnectOutcome(answer: { status: number } | null): DisconnectOutcome {
  if (!answer) return 'unreachable';
  const { status } = answer;
  if ((status >= 200 && status < 300) || status === 401) return 'done';
  if (status === 404 || status === 405) return 'outdated';
  return 'unreachable';
}

/**
 * The Disconnect sheet's title when the desktop could not be told. Only `unreachable`
 * says it couldn't reach the desktop: with the wrong desktop key or another Vault the
 * desktop did answer, and that title over the wrong-key sentence read as two different
 * failures (device run r7d). Those, like an old desktop, get the plain fact instead.
 */
export function disconnectFailureTitle(outcome: Exclude<DisconnectOutcome, 'done'>): string {
  return outcome === 'unreachable' ? 'Couldn’t reach your desktop' : 'Your desktop can’t be told';
}

/**
 * The sentence shown when the desktop could not be told (D3). It has to name the one
 * consequence that bites: the desktop still lists this phone, and it still counts
 * toward the device limit, so pairing again may be refused until it is removed there.
 */
export function disconnectFailureMessage(outcome: Exclude<DisconnectOutcome, 'done'>): string {
  if (outcome === 'wrong-key') return "This doesn't look like your desktop. Re-pair to continue.";
  if (outcome === 'another-vault') return 'Your desktop is using another Vault. Switch back to the paired Vault to reconnect.';
  // v0.30.4: trimmed with the rest of Settings; the one consequence stays whole.
  const consequence =
    'Forgotten here only, the desktop will still list this phone and count it toward its ' +
    'device limit until you disconnect it in its Settings → Phone sync.';
  return outcome === 'outdated'
    ? `Your desktop’s Tesseract is too old to be told from here. ${consequence}`
    : `Couldn’t reach your desktop. Open Tesseract there and try again. ${consequence}`;
}
