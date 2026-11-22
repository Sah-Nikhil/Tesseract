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
// Effects are injected so jest drives it; the real wiring is `api/sync.ts`
// `pushOneNoteNow`.

import type { TesseractObject } from '@tesseract/shared';

export type PushOneResult =
  | { kind: 'pushed' }
  | { kind: 'nothing' }
  | { kind: 'conflict'; current: TesseractObject }
  | { kind: 'unreachable' }
  | { kind: 'failed'; error: unknown };

export interface PushOneDeps<Row extends { modifiedAt: number }> {
  /** This note's pending row, or null when nothing is pending. */
  loadPending: () => Promise<Row | null>;
  /** `POST /objects` with the row. */
  send: (row: Row) => Promise<unknown>;
  /** Clear `needs_push` for exactly the revision sent. */
  clear: (row: Row) => Promise<void>;
  /** The desktop's row when `e` is a 409, else null. */
  conflictOf: (e: unknown) => TesseractObject | null;
  isUnreachable: (e: unknown) => boolean;
}

export async function pushOneNote<Row extends { modifiedAt: number }>(deps: PushOneDeps<Row>): Promise<PushOneResult> {
  const row = await deps.loadPending();
  if (!row) return { kind: 'nothing' };
  try {
    await deps.send(row);
  } catch (e) {
    const current = deps.conflictOf(e);
    if (current) return { kind: 'conflict', current };
    if (deps.isUnreachable(e)) return { kind: 'unreachable' };
    return { kind: 'failed', error: e };
  }
  await deps.clear(row);
  return { kind: 'pushed' };
}
