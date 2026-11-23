// v0.35 round 12: a note whose pending push the desktop refused, as the note screen shows it.
//
// The desktop's `POST /objects` refuses an older `modifiedAt` and answers 200 with the row
// it kept (round 11, `refusedBy`). Round 11 read that answer only when History or a restore
// pushed one note; the full sync still cleared the flag, and its next pull wrote the
// desktop's row over the phone's text. Now every push reads the answer the same way
// (`sendPendingRow`), and a refused note:
//   - keeps `needs_push`, so no pull writes over it (`upsertFromServer` skips pending rows)
//     and every sync sends it again. Sending again is harmless: the desktop refuses it
//     again without recording a version, and once its row says the same thing, or the
//     phone holds a newer edit (typed since), the push is taken and the conflict ends;
//   - gets a refusal record (`db/pushRefusalSql.ts`), written only while the row still
//     holds the refused revision, so the note screen can say so and point to History,
//     where "Take the desktop's version" resolves it (`lib/take-desktop-row.ts`).
//
// The pull may move its cursor past the desktop's newer row while the note is pending.
// That loses nothing: the take fetches the desktop's row again inside its hold, and a
// phone edit that wins replaces the desktop's on the desktop, which keeps a version.
//
// Pure and import-free, so jest drives it and `scripts/lib/push-refusal-sql.test.ts` can
// load it. Which types keep a refused edit is `refusalKeepsPhoneEdit` in `push-loop.ts`.

export interface PushRefusal {
  /** The phone revision the desktop refused (`modifiedAt` sent). */
  sentModifiedAt: number;
  /** The `modifiedAt` of the row the desktop kept instead. */
  desktopModifiedAt: number;
  /** When the refusal was seen (unix ms). */
  at: number;
}

/** The note screen's query key for a note's refusal. */
export function pushRefusalQueryKey(noteId: string): readonly [string, string] {
  return ['notePushRefused', noteId] as const;
}

export function encodePushRefusal(r: PushRefusal): string {
  return JSON.stringify(r);
}

export function parsePushRefusal(value: unknown): PushRefusal | null {
  if (typeof value !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const sent = num(r.sentModifiedAt);
  const desktop = num(r.desktopModifiedAt);
  if (sent === null || desktop === null) return null;
  return { sentModifiedAt: sent, desktopModifiedAt: desktop, at: num(r.at) ?? 0 };
}

/**
 * Whether the note screen says the note is in conflict, given the row's `modified_at` now.
 * An edit made since the refusal that is at least as new as the desktop's row will be
 * taken by the next push (the desktop applies `>=`), so the strip goes away as soon as it
 * is typed. One that is still older (this phone's clock behind the desktop's) is refused
 * again, so the strip stays.
 */
export function refusalStillShows(r: PushRefusal, rowModifiedAt: number): boolean {
  return rowModifiedAt < r.desktopModifiedAt;
}

/** The note screen's sentence for a refused note. */
export const PUSH_REFUSED_MESSAGE =
  "This note changed on your desktop too, so this phone's edits haven't been sent and nothing was overwritten. Open History to take the desktop's version: your phone's title and text stay on the note, to use or discard.";
