import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import * as api from "../lib/api";

// v0.19.7 D2b, second half — the one moment "keep running so your phone can sync"
// is a true sentence.
//
// D2 keeps close-to-tray default-off on purpose: an app that doesn't quit when told
// to quit is user-hostile as a silent default. The cost is discoverability — the
// switch lives in Settings → General, and nobody visits Settings to solve a
// problem they don't know they have. D2b's answer is to *ask* at a moment the user
// is already making a related decision.
//
// FirstRun is one such moment, but a weak one: `server_enabled` is false there, so
// the sentence describes a feature the user hasn't set up. Enabling Phone sync is
// the strong one. Whichever comes first fires; `closeToTrayPromptShown` guarantees
// exactly one of them ever does.
//
// Deliberately NOT a toast. A toast is dismissable by ignoring it, which for a
// question means the answer is always "no" by default — the exact failure D2b
// exists to fix. It is also deliberately not shown on macOS; the caller gates that
// (`supportsCloseToTray`), because there ✕ leaving the app running is the platform
// default and there is nothing to ask (ADR-0026, D17).
export default function CloseToTrayPrompt({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  // Every exit from this dialog records that the question was asked — including Esc
  // and a click on the overlay. "Not now" must not mean "ask me again next time I
  // toggle Phone sync", and neither must walking away from it.
  const answer = async (keepRunning: boolean) => {
    setBusy(true);
    try {
      await api.updateSettings({
        closeToTrayPromptShown: true,
        // Only sent when it changes something. Declining leaves `closeToTray`
        // untouched at its default rather than writing an explicit `false`, so the
        // config records a decision about the *prompt*, not a second opinion about
        // the behaviour.
        ...(keepRunning ? { closeToTray: true } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } finally {
      setBusy(false);
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      open={open}
      // Esc / overlay click counts as declining, not as postponing.
      onOpenChange={(next) => {
        if (!next && !busy) void answer(false);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keep Tesseract running when you close it?</DialogTitle>
          <DialogDescription>
            Your phone can only sync while Tesseract is running. Right now, closing the window
            quits it.
          </DialogDescription>
        </DialogHeader>
        <p className="m-0 text-[13px] text-muted-foreground">
          Turn this on and ✕ hides Tesseract to the tray instead. You can change it any time in
          Settings → General.
        </p>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void answer(false)}>
            No, ✕ should quit
          </Button>
          <Button disabled={busy} onClick={() => void answer(true)}>
            Keep it running
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
