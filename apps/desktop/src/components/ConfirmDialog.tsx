import { useRef, useState, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { currentConfirm, settleConfirm, subscribeConfirm, type PendingConfirm } from "../lib/confirm";

/**
 * Draws every `confirmAction()` and `chooseAction()` question (`lib/confirm.ts`). Mounted
 * once in `main.tsx`.
 * Replaced the dialog plugin's native message box on 2026-09-25, which ignored the
 * app's theme, font and colours.
 *
 * Keyboard: Radix traps focus and Escape answers "no". A recoverable action (Move to
 * Trash) takes the focus, so Enter confirms as the native box's default button did; a
 * `danger` one leaves it on Cancel. Global shortcuts stay off while it is open
 * (`use-shortcuts.ts`'s `modalOpen`), because a native box used to swallow them.
 */
export default function ConfirmDialog() {
  const current = useSyncExternalStore(subscribeConfirm, currentConfirm);
  // Keep drawing the answered question while the close animation plays; without it the
  // text vanishes a frame before the box does.
  const [shown, setShown] = useState<PendingConfirm | null>(current);
  if (current && current !== shown) setShown(current);
  const request = current ?? shown;
  const actionRef = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open && current) settleConfirm(current, false);
      }}
    >
      {request && (
        <AlertDialogContent
          className="sm:max-w-[420px]"
          // No description: drop Radix's dangling aria-describedby (and its console warning).
          {...(request.description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={(e) => {
            // A three-way question (`chooseAction`) leaves the focus on Cancel too.
            if (request.danger || request.altLabel) return;
            e.preventDefault();
            actionRef.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{request.title}</AlertDialogTitle>
            {request.description && (
              <AlertDialogDescription className="[overflow-wrap:anywhere]">{request.description}</AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{request.cancelLabel ?? "Cancel"}</AlertDialogCancel>
            {request.altLabel && (
              // Drawn like Cancel, but a plain button: a second Radix Cancel would take the
              // dialog's opening focus from the real one. Answering empties the queue, which
              // closes the (controlled) dialog.
              <button
                type="button"
                className={buttonVariants({ variant: "outline" })}
                onClick={() => {
                  if (current) settleConfirm(current, "alt");
                }}
              >
                {request.altLabel}
              </button>
            )}
            <AlertDialogAction
              ref={actionRef}
              className={cn(request.danger && buttonVariants({ variant: "destructive" }))}
              onClick={() => {
                if (current) settleConfirm(current, true);
              }}
            >
              {request.okLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
