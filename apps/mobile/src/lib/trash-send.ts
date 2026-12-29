// v0.45.1 (ADR-0066): the sync step that tells the desktop which Objects this phone deleted. The effects
// are injected so jest drives it; the wiring is `api/sync.ts` (step 2b, after the rows and files went up,
// so a capture deleted before it was ever sent still reaches the desktop's Trash whole).

export interface TrashSendDeps {
  /** `POST /objects/:id/trash`. False: the desktop has no such Object. */
  send: (id: string) => Promise<boolean>;
  forget: (id: string) => Promise<void>;
  /** The desktop answered as one that is too old to have the route. */
  isTooOld: (e: unknown) => boolean;
  /** An error that ends the whole run (no desktop, a replaced run). */
  endsRun: (e: unknown) => boolean;
}

export const TRASH_NEEDS_UPDATE = 'Update Tesseract on your desktop to delete from the phone. Until then it is only hidden here.';

/** Sends every due delete. A delete that fails for any reason stays promised, and the Object hidden. */
export async function sendTrash(
  due: readonly { id: string; unsent: boolean }[],
  deps: TrashSendDeps,
): Promise<{ sent: number; errors: string[] }> {
  const errors: string[] = [];
  let sent = 0;
  for (const { id, unsent } of due) {
    try {
      const trashed = await deps.send(id);
      // The desktop doesn't have it and its push hasn't been taken: forgotten now, the push would
      // bring it back as a live Object.
      if (!trashed && unsent) continue;
      await deps.forget(id);
      sent += 1;
    } catch (e) {
      if (deps.endsRun(e)) throw e;
      if (deps.isTooOld(e)) return { sent, errors: [...errors, TRASH_NEEDS_UPDATE] };
      errors.push(`trash ${id}: ${String(e)}`);
    }
  }
  return { sent, errors };
}
