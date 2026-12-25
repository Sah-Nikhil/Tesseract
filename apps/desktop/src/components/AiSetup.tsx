import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleStop, Download, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import * as api from "../lib/api";
import type { AiSetupStatus } from "../lib/api";
import {
  dismissAiSetupOffer,
  fmtBytes,
  isSetupComplete,
  isSetupRunning,
  lacksSpace,
  missingSummary,
  setupActionLabel,
  setupHint,
  setupPct,
  useAiSetupOfferPending,
} from "../lib/aiSetup";
import { SettingRow } from "./settings-ui";

// One-tap AI setup (Windows). The install itself runs in Rust for the life of the app
// (`ai/setup.rs`); these are its two entry points — the offer after first run, and
// Settings → AI models → Recommended models — and they read the same status.

const SETUP_KEY = ["aiSetup"] as const;

/** The installer's status, kept current by its event. Safe to call from several
 *  screens at once: each listener writes the same payload into the same query. */
export function useAiSetup() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: SETUP_KEY, queryFn: api.aiSetupStatus });
  useEffect(() => {
    const un = listen<AiSetupStatus>(api.AI_SETUP_EVENT, (e) => qc.setQueryData(SETUP_KEY, e.payload));
    return () => void un.then((f) => f());
  }, [qc]);
  return q;
}

async function start(qc: ReturnType<typeof useQueryClient>): Promise<boolean> {
  try {
    qc.setQueryData(SETUP_KEY, await api.startAiSetup());
    return true;
  } catch (e) {
    toast.error(`Couldn't start AI setup: ${String(e)}`);
    void qc.invalidateQueries({ queryKey: SETUP_KEY });
    return false;
  }
}

/** Settings → AI models → "Recommended models", on Windows. Replaces the screen-bound
 *  bulk loop: leaving the pane no longer ends the download. */
export function AiSetupRow({ status, disabled }: { status: AiSetupStatus; disabled: boolean }) {
  const qc = useQueryClient();
  const [starting, setStarting] = useState(false);
  const running = isSetupRunning(status);
  const complete = isSetupComplete(status);
  const pct = setupPct(status);

  const onStart = async () => {
    setStarting(true);
    await start(qc);
    setStarting(false);
  };

  const onStop = async () => {
    try {
      qc.setQueryData(SETUP_KEY, await api.stopAiSetup());
    } catch (e) {
      toast.error(`Couldn't stop AI setup: ${String(e)}`);
    }
  };

  return (
    <SettingRow
      label="Recommended models"
      hint={setupHint(status) ?? undefined}
      control={
        complete ? (
          <span className="inline-flex items-center gap-1 text-xs text-success">
            <Check size={13} /> Installed
          </span>
        ) : running ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
            onClick={() => void onStop()}
            disabled={status.phase === "stopping"}
          >
            <CircleStop /> {status.phase === "stopping" ? "Stopping…" : "Stop"}
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => void onStart()}
            disabled={disabled || starting || lacksSpace(status)}
          >
            <Download />
            {starting ? "Starting…" : setupActionLabel(status)}
          </Button>
        )
      }
    >
      {running && <Progress value={pct ?? 0} className="mt-2.5" aria-label="AI setup progress" />}
    </SettingRow>
  );
}

/**
 * Mounted once in App's main shell. Two jobs, both of which must outlive any screen:
 *
 * - **First run's offer.** FirstRun unmounts the moment the Vault exists, so it only
 *   sets a flag (`requestAiSetupOffer`); this asks once the app is usable, with the
 *   size worked out for the AI folder just chosen. Not now leaves setup in Settings.
 * - **The outcome.** A run can finish while any screen is open, so this toasts when it
 *   ends and refreshes what Settings reads.
 */
export function AiSetupOffer({ onOpenSettings }: { onOpenSettings: () => void }) {
  const qc = useQueryClient();
  const setup = useAiSetup();
  const pending = useAiSetupOfferPending();
  const status = setup.data;
  const [starting, setStarting] = useState(false);

  // Announce a finished run once, on the transition out of running.
  const lastPhase = useRef<string | null>(null);
  useEffect(() => {
    const phase = status?.phase ?? null;
    const was = lastPhase.current;
    lastPhase.current = phase;
    if (!status || (was !== "running" && was !== "stopping")) return;
    if (phase === "done") {
      toast.success("AI setup finished.");
    } else if (phase === "failed") {
      toast.warning(status.error ?? "AI setup didn't finish", {
        description: setupHint(status) ?? undefined,
        action: { label: "Open", onClick: onOpenSettings },
      });
    } else if (phase === "stopped") {
      toast("AI setup stopped.");
    } else {
      return;
    }
    void qc.invalidateQueries({ queryKey: ["slots"] });
    void qc.invalidateQueries({ queryKey: ["speechModels"] });
    void qc.invalidateQueries({ queryKey: ["modelStatus"] });
  }, [status, qc, onOpenSettings]);

  // Nothing to offer: not Windows, already installed, already running.
  useEffect(() => {
    if (pending && status && (!status.supported || isSetupComplete(status) || isSetupRunning(status))) {
      dismissAiSetupOffer();
    }
  }, [pending, status]);

  const open = pending && !!status && status.supported && !isSetupComplete(status) && !isSetupRunning(status);
  if (!open || !status) return null;

  const onStart = async () => {
    setStarting(true);
    const ok = await start(qc);
    setStarting(false);
    if (!ok) return;
    dismissAiSetupOffer();
    toast("AI setup is downloading in the background.", {
      description: "Tesseract works while it runs.",
      action: { label: "Progress", onClick: onOpenSettings },
    });
  };

  const short = lacksSpace(status);

  return (
    <Dialog open onOpenChange={(o) => !o && dismissAiSetupOffer()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles size={16} /> Set up AI on this computer?
          </DialogTitle>
          <DialogDescription>
            Downloads {missingSummary(status)} ({fmtBytes(status.remainingBytes)}) for search, titles, image
            captions and memo transcription. Everything runs on this computer. You can keep using Tesseract
            while it downloads; Settings → AI models shows the progress.
          </DialogDescription>
        </DialogHeader>
        {short && (
          <p className="m-0 text-[13px] text-destructive">
            Needs {fmtBytes(status.neededBytes)} free in the model folder; {fmtBytes(status.freeBytes ?? 0)}{" "}
            available. Free some space or choose another folder in Settings → AI models.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={dismissAiSetupOffer}>
            Not now
          </Button>
          <Button onClick={() => void onStart()} disabled={starting || short}>
            <Download />
            {starting ? "Starting…" : setupActionLabel(status)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
