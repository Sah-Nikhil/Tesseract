// v0.35 (ADR-0055 amendment, 2026-11-17): restoring a Note version from the phone.
//
// The restore itself runs on the desktop (`POST /objects/:id/versions/:versionId/restore`),
// which owns history: it keeps the replaced body as a `restore` version and answers with
// the restored row. This file is the order the phone does things in, with every step
// injected so jest can drive it; `api/client.ts` and the database are native and jest
// cannot load them.
//
// The order is the point:
//   1. Unsynced edits to this note go up first. The desktop checks the phone's
//      `modifiedAt` like a PATCH, so a phone still holding an unpushed edit would either
//      be refused (409) or, worse, push that edit later over the restored text.
//      If the push does not get through, nothing is restored.
//   2. The restore, carrying the `modifiedAt` the phone holds *after* that push.
//   3. The answer is written through the pull's own write path (`upsertFromServer`), so
//      the note screen and every list read it like any synced change.
//   4. A 409 means the desktop's copy moved on since the phone last saw it. Its body is
//      that copy (as PATCH's 409 is), so the phone writes it the same way as a restored
//      row, which is the pull of that one row, and lets the user decide again with it in
//      view. (Round 6: not a `runSync` pull, whose page for this note the write gate
//      skips while the restore holds it.)

import type { TesseractObject } from '@tesseract/shared';

import type { HistoryFailure } from './note-history';
import { PushConflictError } from './push-one';

/** The local facts a restore needs about the note. */
export interface LocalNoteState {
  modifiedAt: number;
  needsPush: boolean;
}

/** What one `POST …/restore` came back with. */
export type RestoreCallResult =
  | { kind: 'ok'; object: TesseractObject }
  /** `current` is the desktop's row, the 409's body. */
  | { kind: 'conflict'; current: TesseractObject }
  | { kind: 'failed'; reason: HistoryFailure };

export interface RestoreDeps {
  /** The note as this phone holds it, or null if it is not on the phone. */
  loadNote: () => Promise<LocalNoteState | null>;
  /** Send pending local edits (the sync push). May throw. */
  pushPending: () => Promise<void>;
  /** The desktop call. Never throws. */
  restore: (modifiedAt: number) => Promise<RestoreCallResult>;
  /** Write the restored row through the pull's write path, checking and writing in one
   *  transaction, then read the row back. `written` is false when the row held an
   *  unpushed local edit and was left alone. `local` is the row as the phone's database
   *  now holds it (with its mobile-only fields), or null when it could not be read back. */
  writeLocal: (object: TesseractObject) => Promise<LocalWrite>;
}

/** What `writeLocal` reports. */
export interface LocalWrite {
  written: boolean;
  local: TesseractObject | null;
}

export type RestoreOutcome =
  /** Restored on the desktop and written on the phone. `local` is the verified row read
   *  back from the phone's database, or null when that read failed. */
  | { kind: 'restored'; object: TesseractObject; local: TesseractObject | null }
  /** Restored on the desktop, but the phone's row had a newer local edit by the time
   *  the answer came, so the phone did not overwrite it; the next sync settles it. */
  | { kind: 'restored-not-written'; object: TesseractObject }
  /** The note's unsynced edits could not be sent; nothing was restored. */
  | { kind: 'push-failed' }
  /** The desktop's copy changed since the phone last saw it. The phone wrote the
   *  desktop's row (`pulled` says whether that worked, `local` is it read back); the
   *  user may restore again. */
  | { kind: 'conflict'; pulled: boolean; local: TesseractObject | null }
  | { kind: 'failed'; reason: HistoryFailure }
  /** The note is not on this phone (deleted, or a Vault switch). */
  | { kind: 'missing' };

export async function restoreVersion(deps: RestoreDeps): Promise<RestoreOutcome> {
  let note = await deps.loadNote();
  if (!note) return { kind: 'missing' };

  if (note.needsPush) {
    try {
      await deps.pushPending();
    } catch (e) {
      // Round 11: the desktop refused the phone's edit because its own copy is newer.
      // Trying again can't help, and restoring now would drop the phone's edit unseen:
      // History is where the user chooses (`historyFailureCopy('conflict')`).
      if (e instanceof PushConflictError) return { kind: 'failed', reason: 'conflict' };
      return { kind: 'push-failed' };
    }
    // Read again: the push either cleared the flag (and the desktop's 409 answer, if
    // it had a newer copy, replaced the row and its `modifiedAt`), or it did not get
    // through, in which case the flag is still set and the restore must not go out.
    note = await deps.loadNote();
    if (!note) return { kind: 'missing' };
    if (note.needsPush) return { kind: 'push-failed' };
  }

  const res = await deps.restore(note.modifiedAt);
  switch (res.kind) {
    case 'ok': {
      const { written, local } = await deps.writeLocal(res.object);
      return written
        ? { kind: 'restored', object: res.object, local }
        : { kind: 'restored-not-written', object: res.object };
    }
    case 'conflict': {
      try {
        const { written, local } = await deps.writeLocal(res.current);
        return { kind: 'conflict', pulled: written, local };
      } catch {
        return { kind: 'conflict', pulled: false, local: null };
      }
    }
    case 'failed':
      return { kind: 'failed', reason: res.reason };
  }
}

/**
 * The restored row from the answer, or null when it is not the note asked about. The
 * pull writes whatever it is handed, so a malformed answer must stop here.
 */
export function parseRestoredObject(body: unknown, objectId: string): TesseractObject | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as Record<string, unknown>;
  if (o.id !== objectId) return null;
  if (typeof o.type !== 'string' || typeof o.modifiedAt !== 'number' || typeof o.createdAt !== 'number') return null;
  if (o.content !== null && typeof o.content !== 'string') return null;
  return body as TesseractObject;
}

/** The sentence for each outcome that is not a plain success. */
export function restoreOutcomeMessage(outcome: Exclude<RestoreOutcome, { kind: 'restored' }>): string {
  switch (outcome.kind) {
    case 'restored-not-written':
      return 'Restored on your desktop. This phone had a newer edit to the note, so it will show the restored text after the next sync.';
    case 'push-failed':
      return 'This note has edits that haven’t reached your desktop yet, and they couldn’t be sent just now. Nothing was restored. Try again when your desktop is reachable.';
    case 'conflict':
      return outcome.pulled
        ? 'This note changed on your desktop since this phone last saw it. The phone has the latest copy now. Restore this version anyway?'
        : 'This note changed on your desktop since this phone last saw it, and the latest copy couldn’t be fetched. Try again in a moment.';
    case 'missing':
      return 'This note is no longer on this phone.';
    case 'failed':
      switch (outcome.reason) {
        case 'offline':
          return 'Connect to your desktop to restore this version.';
        case 'cleartext':
          return 'Restoring needs Tailscale: your desktop still accepts local-network connections, and that link isn’t encrypted yet.';
        case 'not-found':
          return 'Your desktop no longer has this version.';
        case 'trashed':
          return "This note is in the desktop's Trash. Restore it there first.";
        case 'not-synced':
          return "This note hasn't reached your desktop yet. Try again once it syncs.";
        case 'flush-failed':
          return "Your latest edits to this note couldn't be saved on this phone, so nothing was restored.";
        case 'conflict':
          return 'This note changed on your desktop too. Open its History to choose which version to keep.';
        case 'failed':
          return 'Your desktop couldn’t restore this version. Try again in a moment.';
      }
  }
}

/** Whether "Restore" may be offered again after this outcome. */
export function canRetryRestore(outcome: Exclude<RestoreOutcome, { kind: 'restored' }>): boolean {
  switch (outcome.kind) {
    case 'conflict':
    case 'push-failed':
      return true;
    case 'failed':
      // A conflict is settled in History, not by restoring again.
      return outcome.reason !== 'not-found' && outcome.reason !== 'conflict';
    case 'restored-not-written':
    case 'missing':
      return false;
  }
}
