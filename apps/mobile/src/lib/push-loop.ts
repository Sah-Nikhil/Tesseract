// v0.35 round 12: the full sync's push step (`api/sync.ts` `runSyncInner` step 1), moved
// here so jest drives it.
//
// It read a 200 as delivery and cleared `needs_push`. The desktop's `POST /objects`
// answers 200 for a push its last-writer-wins check refused, with the row it kept, so a
// background sync dropped a conflicting phone edit before History ever saw it: the flag
// went to 0 and the next pull wrote the desktop's row over the phone's text. Every answer
// is now read by the same `sendPendingRow` the single-note push uses (round 11's
// `refusedBy`), and a refused row is never cleared as sent:
//   - a Note keeps its pending edit (`keepRefused` records the refusal for the note
//     screen, `lib/push-refusal.ts`); History's "Take the desktop's version" resolves it;
//   - any other type takes the desktop's row (last-writer-wins, as a 409 always meant),
//     but only after the vocabulary pull (its Collection may be new) and only while the
//     phone's row is still the revision that was refused (`takeDesktop`, `api/sync.ts`).
// No desktop ends the run at once, as before; any other failure is one error line and the
// row stays pending for the next run.

import type { TesseractObject } from '@tesseract/shared';

import { hasVersionHistory } from './note-history';
import { sendPendingRow, type PushedRow, type PushSendDeps } from './push-one';

/**
 * Whether a refused push keeps the phone's edit pending (a Note, which History can
 * resolve) or takes the desktop's row (every other type, the documented last-writer-wins:
 * IMPLEMENTATION_PLAN v0.11, "a 409 takes the server row"). Another type has no History
 * and nowhere to offer the phone's version, so keeping it pending would stall that row
 * for good: the desktop would refuse every push, and no pull would ever write it again.
 */
export function refusalKeepsPhoneEdit(type: string): boolean {
  return hasVersionHistory(type);
}

export interface PendingPushRow extends PushedRow {
  id: string;
  type: string;
}

export interface PushLoopDeps<Row extends PendingPushRow> extends PushSendDeps<Row> {
  /** Before each row is sent (1-based), for the run's progress mark. */
  onRow?: (index: number, total: number) => void;
  /** The desktop took the row: clear `needs_push` for exactly the revision sent. */
  delivered: (row: Row, answer: unknown) => Promise<void>;
  /** The desktop refused a Note: it stays pending; record the refusal. */
  keepRefused: (row: Row, current: TesseractObject) => Promise<void>;
}

export interface PushLoopResult<Row extends PendingPushRow> {
  pushed: number;
  /** Each delivered row with the desktop's answer (the row it kept). */
  delivered: { row: Row; answer: unknown }[];
  /** Notes the desktop refused; they stay pending. */
  keptPending: Row[];
  /** Other types the desktop refused: the caller takes `current` after the vocabulary pull. */
  takeDesktop: { row: Row; current: TesseractObject }[];
  errors: string[];
}

/** Push every pending row once, in order. Throws the first "no desktop" error. */
export async function pushPendingRows<Row extends PendingPushRow>(
  rows: readonly Row[],
  deps: PushLoopDeps<Row>,
): Promise<PushLoopResult<Row>> {
  const out: PushLoopResult<Row> = { pushed: 0, delivered: [], keptPending: [], takeDesktop: [], errors: [] };
  let index = 0;
  for (const row of rows) {
    index += 1;
    deps.onRow?.(index, rows.length);
    const sent = await sendPendingRow(row, deps);
    switch (sent.kind) {
      case 'delivered':
        try {
          await deps.delivered(row, sent.answer);
          out.pushed += 1;
          out.delivered.push({ row, answer: sent.answer });
        } catch (e) {
          // v0.37.2 (review round 2): a pairing change or a superseded run (both "unreachable")
          // ends the loop: nothing more of this run is sent. The flag is still set either way.
          if (deps.isUnreachable(e)) throw e;
          // The flag is still set, so the next run sends the row again.
          out.errors.push(`push ${row.id}: ${String(e)}`);
        }
        break;
      case 'refused':
        if (refusalKeepsPhoneEdit(row.type)) {
          out.keptPending.push(row);
          // The edit is kept by the flag; the record is only what the note screen reads.
          await deps.keepRefused(row, sent.current).catch((e: unknown) => {
            if (deps.isUnreachable(e)) throw e; // v0.37.2 (review round 2)
            out.errors.push(`push ${row.id}: ${String(e)}`);
          });
        } else {
          out.takeDesktop.push({ row, current: sent.current });
        }
        break;
      case 'unreachable':
        // v0.31.8 (D): no desktop anywhere ends the run; every later step would fail the
        // same way. The unpushed rows keep their `needs_push`.
        throw sent.error;
      case 'failed':
        out.errors.push(`push ${row.id}: ${String(sent.error)}`);
        break;
    }
  }
  return out;
}
