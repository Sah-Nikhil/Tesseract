// v0.35 round 10: push ONE note's pending changes and say exactly what happened.
//
// Opening History (and a restore) used to run the whole sync to send one note. That
// pushed every pending note, and the caller then read "needs_push is clear" as "the
// desktop has it". A cleared flag proves nothing about delivery, and on a 409 the full
// sync's handler is the place a pending row meets the desktop's newer one. Here only the
// one row goes, and the answer is the push's own result:
//   - `pushed`: the desktop took this exact row (its `needs_push` is then cleared, but
//     only for the revision that was sent).
//   - `nothing`: the note had nothing pending when asked.
//   - `conflict`: the desktop has a newer row. Nothing local is changed: the phone's edit
//     stays pending and the caller decides what to show (`current` is the desktop's row).
//   - `unreachable` / `failed`: not delivered; nothing changed.
//
// Round 11: a 200 is not proof of delivery either. The desktop's `POST /objects` is an
// upsert whose last-writer-wins `WHERE` refuses an older `modifiedAt` without an error: it
// answers 200 with the row it kept (`upsert_object_core` ends in `fetch_one`). Read as
// `pushed`, that cleared the flag on an edit the desktop never took, and the next pull
// wrote the desktop's row over the phone's text with nothing kept. So the answer is
// checked (`refusedBy`): newer than what was sent and different in title or body means
// refused, which is a `conflict` exactly like a 409.
//
// Round 12: the full sync's push loop (`lib/push-loop.ts`) reads every answer through the
// same `sendPendingRow`, so a background sync can't clear the flag on a refused 200 either.
//
// Effects are injected so jest drives it; the real wiring is `api/sync.ts`
// `pushOneNoteNow`.

import type { TesseractObject } from '@tesseract/shared';

export type PushOneResult =
  | { kind: 'pushed' }
  | { kind: 'nothing' }
  | { kind: 'conflict'; current: TesseractObject }
  | { kind: 'unreachable' }
  | { kind: 'failed'; error: unknown };

/** What a pushed row must carry for its answer to be checked. */
export interface PushedRow {
  id?: string;
  modifiedAt: number;
  title?: string | null;
  content?: string | null;
}

export interface PushOneDeps<Row extends PushedRow> {
  /** This note's pending row, or null when nothing is pending. */
  loadPending: () => Promise<Row | null>;
  /** `POST /objects` with the row; resolves with the desktop's answer (the row it kept). */
  send: (row: Row) => Promise<unknown>;
  /** Clear `needs_push` for exactly the revision sent. */
  clear: (row: Row) => Promise<void>;
  /** The desktop's row when `e` is a 409, else null. */
  conflictOf: (e: unknown) => TesseractObject | null;
  isUnreachable: (e: unknown) => boolean;
  /** Round 12: the desktop refused this row; record it so the note screen points to
   *  History (`lib/push-refusal.ts`). Best effort: a failure here changes no result. */
  recordRefusal?: (row: Row, current: TesseractObject) => Promise<void>;
}

/** What one `POST /objects` of a pending row says, read the same way by the single-note
 *  push and the full sync's push loop (round 12). */
export type PushSendResult =
  /** The desktop took the row; `answer` is the row it kept. */
  | { kind: 'delivered'; answer: unknown }
  /** A 409, or a 200 whose row says the desktop kept its own newer one (`refusedBy`). */
  | { kind: 'refused'; current: TesseractObject }
  | { kind: 'unreachable'; error: unknown }
  | { kind: 'failed'; error: unknown };

export type PushSendDeps<Row extends PushedRow> = Pick<PushOneDeps<Row>, 'send' | 'conflictOf' | 'isUnreachable'>;

/** A pushed note the desktop refused (`restore` and History stop on it). */
export class PushConflictError extends Error {
  constructor(public readonly current: TesseractObject) {
    super('this note changed on the desktop too');
  }
}

/**
 * The desktop's row when its 200 answer says the push was refused, else null.
 *
 * Refused means the row it kept is newer than the one sent (an applied push stores the
 * sent `modifiedAt` exactly) and differs from it in title or body. A newer row that says
 * the same thing loses nothing, so it counts as delivered. An answer that is not a row (an
 * older desktop, an empty body) is not evidence of anything and reads as delivered, as it
 * did before.
 */
export function refusedBy(sent: PushedRow, answer: unknown): TesseractObject | null {
  if (!answer || typeof answer !== 'object') return null;
  const a = answer as Record<string, unknown>;
  if (typeof a.modifiedAt !== 'number' || !(a.modifiedAt > sent.modifiedAt)) return null;
  if (sent.id !== undefined && typeof a.id === 'string' && a.id !== sent.id) return null;
  // An empty title and no title are the same note (`phoneCopyFor` reads them alike).
  const sameTitle = (a.title || null) === (sent.title || null);
  const sameBody = (a.content ?? null) === (sent.content ?? null);
  return sameTitle && sameBody ? null : (answer as TesseractObject);
}

/**
 * Send one pending row and read the answer. Changes nothing locally: what a delivery or a
 * refusal does to the phone's row is the caller's (`pushOneNote`, `pushPendingRows`).
 */
export async function sendPendingRow<Row extends PushedRow>(row: Row, deps: PushSendDeps<Row>): Promise<PushSendResult> {
  let answer: unknown;
  try {
    answer = await deps.send(row);
  } catch (e) {
    const current = deps.conflictOf(e);
    if (current) return { kind: 'refused', current };
    if (deps.isUnreachable(e)) return { kind: 'unreachable', error: e };
    return { kind: 'failed', error: e };
  }
  // Round 11: refused without an error. Nothing local changes, as for a 409.
  const refused = refusedBy(row, answer);
  return refused ? { kind: 'refused', current: refused } : { kind: 'delivered', answer };
}

export async function pushOneNote<Row extends PushedRow>(deps: PushOneDeps<Row>): Promise<PushOneResult> {
  const row = await deps.loadPending();
  if (!row) return { kind: 'nothing' };
  const sent = await sendPendingRow(row, deps);
  switch (sent.kind) {
    case 'delivered':
      await deps.clear(row);
      return { kind: 'pushed' };
    case 'refused':
      await deps.recordRefusal?.(row, sent.current).catch(() => {});
      return { kind: 'conflict', current: sent.current };
    case 'unreachable':
      return { kind: 'unreachable' };
    case 'failed':
      return { kind: 'failed', error: sent.error };
  }
}
