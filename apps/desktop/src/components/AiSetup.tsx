import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleStop, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import * as api from "../lib/api";
import type { AiSetupStatus } from "../lib/api";
import {
  isSetupComplete,
  isSetupRunning,
  lacksSpace,
  setupActionLabel,
  setupHint,
  setupPct,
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
          <span className="inline-flex items-center gap-1 text-sm text-success">
            <Check size={16} /> Installed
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
      {running && <Progress value={pct ?? 0} className="mt-3" aria-label="AI setup progress" />}
    </SettingRow>
  );
}

/** Mounted once in App's main shell: a run can finish while any screen is open, so this says how it
 *  ended and refreshes what Settings reads. First run starts one itself (v0.43). */
export function AiSetupOutcome({ onOpenSettings }: { onOpenSettings: () => void }) {
  const qc = useQueryClient();
  const status = useAiSetup().data;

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

  return null;
}
