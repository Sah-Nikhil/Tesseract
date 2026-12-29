import type { TesseractObject } from '@tesseract/shared';
import { useCallback } from 'react';

import { getDb } from '@/db';
import { trashObjectHere, untrashObjectHere } from '@/db/queries';
import { useCaptureRefresh } from '@/hooks/use-capture';
import { cardText } from '@/lib/object-card';
import { showToast } from '@/lib/toast';
import { closeUndo, offerUndo, SEND_AFTER_MS } from '@/lib/undo-trash';

/** v0.45.1 (ADR-0066): deleting from a list. It goes to the desktop's Trash at the first sync after the
 *  time for Undo. */
export function useTrash() {
  const { refresh, syncThenRefresh } = useCaptureRefresh();

  /** False when nothing was deleted, so the card can come back. */
  const trash = useCallback(
    async (object: TesseractObject): Promise<boolean> => {
      if (object.type === 'custom_canvas') {
        showToast('Delete a Canvas on your desktop. Everything on it goes with it.');
        return false;
      }
      try {
        const now = Date.now();
        const hidden = await trashObjectHere(await getDb(), object.id, now, now + SEND_AFTER_MS);
        if (hidden) offerUndo({ id: object.id, title: cardText(object).title });
        refresh();
        // Missed when the app is closed first: the next sync finds the promise in the database.
        setTimeout(syncThenRefresh, SEND_AFTER_MS + 200);
        return hidden;
      } catch {
        showToast("Couldn't delete that. Try again.");
        return false;
      }
    },
    [refresh, syncThenRefresh],
  );

  const undo = useCallback(
    async (id: string) => {
      closeUndo();
      try {
        if (!(await untrashObjectHere(await getDb(), id))) showToast('It is already in the Trash on your desktop. Restore it there.');
      } catch {
        showToast("Couldn't bring that back. It will be in the Trash on your desktop.");
      }
      refresh();
    },
    [refresh],
  );

  return { trash, undo };
}
