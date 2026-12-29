// v0.45.1 (ADR-0066): the sync step that tells the desktop which Objects this phone deleted. The effects
// are injected so jest drives it; the wiring is `api/sync.ts` (step 3c).
//
// What must reach the desktop first, so its Trash holds everything and a purge there can't take the only
// copy: the Object's row, and every recording or photo of it. Until then the delete waits, hidden here.

export interface DueTrash {
  id: string;
  /** Names this one delete (`db/trashSql.ts`). */
  sendAfter: number;
  /** Its row has changes the desktop hasn't taken. */
  unsent: boolean;
  /** A file of it is still only on this phone. */
  files: boolean;
}

export interface TrashSendDeps {
  /** Before each one, for the run's progress mark: many slow answers are still progress. */
  onItem?: (index: number, total: number) => void;
  /** This run's push of the row was refused, because it was changed on the desktop too. */
  wasRefused: (id: string) => boolean;
  /** Sends the phone's refused text to the Trash as a Note of its own. */
  keepRefusedText: (id: string) => Promise<void>;
  /** False when Undo was first. */
  claim: (item: DueTrash) => Promise<boolean>;
  /** `POST /objects/:id/trash`. Resolves whether or not the desktop still had the Object. */
  send: (id: string) => Promise<unknown>;
  forget: (item: DueTrash) => Promise<void>;
  /** The desktop answered as one that is too old to have the route. */
  isTooOld: (e: unknown) => boolean;
  /** An error that ends the whole run (no desktop, a replaced run). */
  endsRun: (e: unknown) => boolean;
}

export const TRASH_NEEDS_UPDATE = 'Update Tesseract on your desktop to delete from the phone. Until then it is only hidden here.';

/** Sends every due delete that may go. One that fails for any reason stays promised and hidden. */
export async function sendTrash(due: readonly DueTrash[], deps: TrashSendDeps): Promise<{ sent: number; errors: string[] }> {
  const errors: string[] = [];
  let sent = 0;
  let index = 0;
  for (const item of due) {
    index += 1;
    deps.onItem?.(index, due.length);
    const refused = item.unsent && deps.wasRefused(item.id);
    if (item.files || (item.unsent && !refused)) continue;
    try {
      if (!(await deps.claim(item))) continue;
      if (refused) await deps.keepRefusedText(item.id);
      await deps.send(item.id);
      await deps.forget(item);
      sent += 1;
    } catch (e) {
      if (deps.endsRun(e)) throw e;
      if (deps.isTooOld(e)) return { sent, errors: [...errors, TRASH_NEEDS_UPDATE] };
      errors.push(`trash ${item.id}: ${String(e)}`);
    }
  }
  return { sent, errors };
}
