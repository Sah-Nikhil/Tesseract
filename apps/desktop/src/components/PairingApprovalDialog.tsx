import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { Smartphone } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import * as api from "../lib/api";
import type { PairingRequest } from "../lib/api";
import { offerDirectConnections } from "../lib/direct-connections";

// v0.21 D5 (ADR-0032) — the second lock on pairing, and the one you can see.
//
// A phone that scans the QR does not get access; it gets a claim on a Pairing Code,
// which raises this. The phone's `POST /pair` is *blocked* on the answer for up to
// 90 seconds, so Approve and Deny both release it immediately and the button is a
// real one — nothing has been granted while this is on screen.
//
// Three things that look like details and are not:
//
//   * **Mounted once, globally** (App.tsx), because a pairing request can arrive
//     while any screen is open — including none, since v0.19.7 lets the app run with
//     its window hidden in the tray. The Rust side calls `show_main_window` before
//     emitting, so there is a webview to receive this.
//   * **It also asks on mount** (`pendingPairing`). The event is the normal path, but
//     a webview that reloaded would miss it and leave a phone waiting the full
//     timeout with no dialog anywhere.
//   * **Deny is the default action.** Esc, the overlay, and the ✕ all decline. The
//     safe answer must be the one you get by doing nothing, which is the opposite of
//     the usual "primary action is confirm" reflex.
export default function PairingApprovalDialog() {
  const qc = useQueryClient();
  const [request, setRequest] = useState<PairingRequest | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The recovery path (see header) — a request already waiting when this mounts.
    void api.pendingPairing().then((p) => {
      if (p) setRequest(p);
    });
  }, []);

  useEffect(() => {
    const un = listen<PairingRequest>("pairing-request", (e) => setRequest(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    // The phone gave up before anyone answered. Close the dialog rather than leave a
    // live-looking Approve button that would fail — the request it refers to is gone.
    const un = listen<string>("pairing-request-expired", (e) => {
      setRequest((cur) => {
        if (cur && cur.requestId === e.payload) {
          toast.info("A device stopped waiting to be paired.");
          return null;
        }
        return cur;
      });
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  const answer = useCallback(
    async (approved: boolean) => {
      if (!request) return;
      setBusy(true);
      let paired = false;
      try {
        await api.answerPairing(request.requestId, approved);
        if (approved) {
          paired = true;
          toast.success(`${request.deviceName} is now paired.`);
          await qc.invalidateQueries({ queryKey: ["devices"] });
        }
      } catch (e) {
        // The usual cause is the 90s timeout landing between the click and the IPC.
        // Say so plainly instead of showing a raw error — nothing was granted.
        toast.error(`That pairing request is no longer waiting (${String(e)}).`);
      } finally {
        setBusy(false);
        setRequest(null);
      }
      // v0.32 D13 (amended 2026-10-19): the one-time direct-connections question, after
      // this dialog has closed. It decides for itself whether to show.
      if (paired) void offerDirectConnections(qc);
    },
    [request, qc],
  );

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(next) => {
        if (!next && !busy) void answer(false);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="size-4" /> Pair this device?
          </DialogTitle>
          <DialogDescription>
            A device scanned your pairing code and is waiting for you to approve it. It gets
            no access to this Vault unless you approve.
          </DialogDescription>
        </DialogHeader>

        {request && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-muted-foreground">Device</dt>
            <dd className="m-0 font-medium">{request.deviceName}</dd>
            <dt className="text-muted-foreground">Platform</dt>
            <dd className="m-0">{request.platform}</dd>
            {/* v0.32 (D5): the phone's Device Key, where the IP used to be. An address
                proves nothing about which phone is asking; the key is what this
                desktop will trust from now on. */}
            <dt className="text-muted-foreground">Device Key</dt>
            <dd className="m-0 font-mono text-[13px] font-medium tracking-[0.08em]">{request.keyShort}</dd>
          </dl>
        )}

        <p className="m-0 text-[12.5px] leading-[1.55] text-muted-foreground">
          Compare this code with the one on the phone&apos;s screen. Approve only if they match.
        </p>

        <p className="m-0 text-[12.5px] leading-[1.55] text-muted-foreground">
          If you weren&apos;t expecting this, decline. Whoever sent it can see your pairing
          code, which means they can see your screen.
        </p>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void answer(false)}>
            Don&apos;t pair
          </Button>
          <Button disabled={busy} onClick={() => void answer(true)}>
            Approve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
