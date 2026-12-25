/**
 * v0.30 (ADR-0045) — the Insights screen's answer to "why is this feed empty?".
 *
 * An empty feed has two readings and the screen could not tell you which applied:
 * the scan ran and found nothing, or nothing has been scanned because the queue is
 * backed up, a model is missing, or `embed_text` is failing. The Rust core already
 * treats that exact ambiguity as a defect — `SyncSummary.awaiting_embedding` is
 * counted from `sync_jobs` rather than from missing embedding rows for no other
 * reason than to separate a stalled drain from an idle vault. This carries the
 * distinction up to where a person meets the consequence.
 *
 * It is **not** an Insight. CONTEXT.md reserves that term for suggestions the user
 * approves or dismisses, and D9 forbids ever rendering a job as an approve/dismiss
 * card or counting one in the pending-suggestion total. A labelled panel beside the
 * feed blurs nothing; a job wearing a card's clothes would.
 *
 * v0.40.4: closed until asked for. The screen's corner says "7 didn't finish" or "3 in
 * progress" without being asked, and opens it; an empty feed still says why in its own words.
 *
 * The queue readout itself is `JobQueueView`, still presentational — it moved here from
 * Settings' Job queue page, which v0.30 deletes (D3). Keeping one component is the point:
 * two homes for one readout is how they drift.
 */
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api";
import { Button } from "@/components/ui/button";
import { JobQueueView } from "@/components/JobQueueView";
import { RetagPanelBlock } from "@/components/RetagProgress";
import { MemoTimingsPanelBlock } from "@/components/MemoTimings";
import { useFailedJobs, useQueueSummary } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function BackgroundWorkPanel({ onClose, className }: { onClose: () => void; className?: string }) {
  const qc = useQueryClient();
  const summary = useQueueSummary();
  const failed = useFailedJobs();
  const [busy, setBusy] = useState(false);

  // The keyboard goes to the panel it just opened, and Escape closes it from anywhere on the
  // screen, unless something in front of it (a menu, a dialog, a choice) used that Escape.
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const retry = async () => {
    setBusy(true);
    try {
      const n = await api.retryFailedJobs();
      await qc.invalidateQueries({ queryKey: ["queueSummary"] });
      await qc.invalidateQueries({ queryKey: ["failedJobs"] });
      await qc.invalidateQueries({ queryKey: ["failedJobsCount"] });
      // v0.28.2: say what happened. This had `try/finally` and no `catch`, so when
      // `retry_failed`'s UPDATE hit the dedup index and rolled back, the rejection
      // went nowhere: the button span, reset, and changed nothing, on every press.
      // A command that reports a count must render the count, or "it did nothing"
      // and "it did nothing visible" stay indistinguishable.
      toast.success(n === 0 ? "No failed jobs to retry." : `Retrying ${n} job${n === 1 ? "" : "s"}.`);
    } catch (e) {
      toast.error(`Couldn't retry: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      aria-label="Background work"
      className={cn(
        "w-70 shrink-0 animate-in overflow-y-auto border-l border-border bg-background px-4 pt-6 pb-6 duration-200 ease-out fade-in-0 slide-in-from-right-4 motion-reduce:animate-none",
        className,
      )}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="m-0 text-lg font-semibold">Background work</h3>
        <Button
          ref={closeRef}
          variant="ghost"
          size="icon-sm"
          className="-mr-1 text-muted-foreground"
          title="Close"
          aria-label="Close Background work"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <p className="m-0 mb-4 text-sm text-muted-foreground">Insights only use finished work.</p>
      {/* v0.31.23: a re-tag run, while one is going: its bar and Cancel. */}
      <RetagPanelBlock />
      <MemoTimingsPanelBlock />
      <JobQueueView
        rows={summary.data ?? []}
        failed={failed.data ?? []}
        onRetry={() => void retry()}
        retrying={busy}
      />
    </aside>
  );
}
