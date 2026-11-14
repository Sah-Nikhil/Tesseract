import { connectionFailureMessage } from './pairing-payload';

// v0.32 (review r9, L1): the errors `api/client.ts` throws when the paired desktop can't be
// used. They live here, away from the client's native imports, so `lib/reachability.ts`
// can recognise them by class and jest can test the real ones. `api/client.ts` re-exports
// them; import them from either.

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    super(`API error ${status}`);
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
    this.message = connectionFailureMessage('unauthorized');
  }
}

/** The peer that answered isn't the paired desktop's key (`ERR_IROH_WRONG_KEY`). */
export class WrongDesktopKeyError extends Error {
  constructor() { super(connectionFailureMessage('wrong-key')); }
}

/** The paired desktop answered, but from another Vault. */
export class AnotherVaultError extends Error {
  constructor() { super(connectionFailureMessage('another-vault')); }
}

/**
 * v0.32 Stage A: the stored credential changed (Disconnect and a new pairing) while a
 * probe, walk or request for the previous one was out. Whatever that answer says describes
 * a pairing that is gone, so it is dropped instead of being applied to the new one. Not one
 * of D11's connection failures: the pairing stored now may be fine (review r9, L2).
 */
export class PairingChangedError extends Error {
  constructor() {
    super('the pairing changed while the desktop was being found');
  }
}
