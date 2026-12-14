import { useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { answerQuit, quitState, subscribeQuit } from "../lib/quitFlow";

/**
 * v0.36 fix round 11 (the user's decision of 2026-11-22): what a quit shows while it waits for
 * the editors' saves (`lib/quitFlow.ts`). "Saving your notes before quitting…" while saving;
 * if a save fails or takes too long, a question with three ways out. Drawn in the app's own
 * AlertDialog style (never `window.confirm` or the dialog plugin). Escape and clicking outside
 * do nothing: one of the three buttons must be picked. Mounted once in `App.tsx`. Fix round 13:
 * the buttons are off while a picked one's work runs (the clipboard write, the finish); Try
 * again goes back to "Saving…" with the same bounded wait.
 */
export default function QuitPrompt() {
  const state = useSyncExternalStore(subscribeQuit, quitState);
  if (state.phase === "idle") return null;
  if (state.phase === "saving") {
    return (
      <div
        role="dialog"
        aria-modal="true"
        data-state="open"
        aria-label="Saving your notes before quitting"
        className="fixed inset-0 z-50 grid place-items-center bg-background/40"
      >
        <div className="rounded-lg border bg-card px-4 py-2.5 text-[13px] shadow-sm">Saving your notes before quitting…</div>
      </div>
    );
  }
  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>Your notes aren't all saved</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {state.reason} Quitting now would lose what isn't saved.
            {state.copyError && (
              <span role="alert" className="mt-2 block text-destructive">
                {state.copyError}
              </span>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={state.busy} onClick={() => answerQuit("stay")}>
            Don't quit
          </Button>
          <Button variant="outline" disabled={state.busy} onClick={() => answerQuit("copy")}>
            {/* v0.39: a drawing has no text to copy; the choice is the same quit. */}
            {state.canCopy ? "Copy text and quit" : "Quit without saving"}
          </Button>
          <Button autoFocus disabled={state.busy} onClick={() => answerQuit("retry")}>
            Try again
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
