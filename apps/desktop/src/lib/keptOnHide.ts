// v0.36 (ADR-0055 Amendment 6, 2026-11-19): hiding the window with "Changed on your phone"
// up keeps the desktop typing as the note and the phone's text in History (as leaving does,
// Amendment 5a). When the window is shown again, a toast says so and offers **Use phone's
// version instead**: one click restores the phone's text from History.
//
// Fix round 6: the toast restores the exact version the keep recorded (`keep_desktop_typing`
// returns its id — a second phone edit before the keep made a remembered body stale,
// review r5 P2-5); it restores through the same editor-aware path as History
// (`lib/noteRestore.ts`, review r5 P1-1; since fix round 7 that engine locks, saves and
// takes away every open editor of the note, review r6 P1-1); and an entry recorded while the window is already
// visible again (tray Open during the hide's save, review r5 P2-1) is shown at once.
//
// The note editor records a kept note here; `App.tsx` registers the presenter, marks the
// window hidden when a hide starts and shown on `window-shown`.

import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isNoteChangedElsewhere } from "./api";
import { isRestoreStillRunning, restoreNoteVersionAnywhere } from "./noteRestore";

export interface KeptOnHide {
  noteId: string;
  /** The version holding the phone's text the typing was kept over. */
  versionId: string;
}

const kept = new Map<string, KeptOnHide>();
let windowVisible = true;
let present: ((entry: KeptOnHide) => void) | null = null;

/** `App.tsx`: how to show one entry (the toast). */
export function setKeptOnHidePresenter(p: ((entry: KeptOnHide) => void) | null): void {
  present = p;
}

/** A hide is starting: entries wait for the window to come back. */
export function markWindowHidden(): void {
  windowVisible = false;
}

/** The window is visible again: show what waited. */
export function markWindowShown(): void {
  windowVisible = true;
  for (const entry of takeKeptOnHide()) present?.(entry);
}

export function rememberKeptOnHide(entry: KeptOnHide): void {
  if (windowVisible && present) {
    present(entry);
    return;
  }
  kept.set(entry.noteId, entry);
}

/** The kept notes since the last show, cleared. */
export function takeKeptOnHide(): KeptOnHide[] {
  const all = [...kept.values()];
  kept.clear();
  return all;
}

/** "Use phone's version instead": restore exactly the recorded version, editor-aware. */
export async function restorePhoneVersion(qc: QueryClient, entry: KeptOnHide): Promise<{ replacedKept: boolean }> {
  const { replacedKept } = await restoreNoteVersionAnywhere(qc, entry.noteId, entry.versionId);
  return { replacedKept };
}

/** The toast for one kept note: up until it is closed or used. */
export function keptOnHideToast(qc: QueryClient, entry: KeptOnHide, titleOf: (noteId: string) => string | null): void {
  const full = titleOf(entry.noteId);
  const title = full && full.length > 40 ? `${full.slice(0, 39).trimEnd()}…` : full;
  toast("Your typing was kept over the phone's change", {
    id: `kept-on-hide-${entry.noteId}`,
    description: `${title ? `“${title}”: ` : ""}the phone's text is in the note's history.`,
    duration: Infinity,
    closeButton: true,
    action: {
      label: "Use phone's version instead",
      onClick: () =>
        void restorePhoneVersion(qc, entry)
          .then(({ replacedKept }) =>
            toast.success(
              replacedKept
                ? "The phone's version is back. Your typing is in the note's history (Before restore)."
                : "The phone's version is back.",
            ),
          )
          .catch((e) => {
            // Fix round 8: issued but not answered — not a failure; say so, and say when it lands.
            if (isRestoreStillRunning(e)) {
              toast.warning(`The phone's version is still being restored: ${e.message}.`);
              void e.late.then(
                () => toast.success("The phone's version is back."),
                (err: unknown) => toast.error(`Couldn't use the phone's version: ${String(err)}. Your text is unchanged.`),
              );
              return;
            }
            // The base check's code in plain words (as the History panel says it).
            const why = isNoteChangedElsewhere(e)
              ? "the phone changed this note again. Choose on the strip first, then try again"
              : e instanceof Error
                ? e.message
                : String(e);
            toast.error(`Couldn't use the phone's version: ${why}. Your text is unchanged.`);
          }),
    },
  });
}
