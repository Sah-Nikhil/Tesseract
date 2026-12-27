import { toast } from "sonner";
import { dropUndo, pushUndo, type UndoEntry } from "./undo";

/** Says what was done, with an Undo in the toast. The same step can be taken back with the keyboard. */
export function toastUndo(message: string, entry: UndoEntry): void {
  pushUndo(entry);
  toast(message, {
    action: {
      label: "Undo",
      onClick: () => {
        if (!dropUndo(entry)) return;
        void Promise.resolve(entry.undo()).catch((e) => toast.error(`Couldn’t undo: ${String(e)}`));
      },
    },
  });
}
