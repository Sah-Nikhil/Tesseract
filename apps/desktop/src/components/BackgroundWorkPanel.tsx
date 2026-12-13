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
 * The queue readout itself is `JobQueueView`, unchanged and still presentational —
 * it moved here from Settings' Job queue page, which v0.30 deletes (D3). Keeping one
 * component is the point: two homes for one readout is how they drift.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api";
import { JobQueueView } from "@/components/JobQueueView";
import { RetagPanelBlock } from "@/components/RetagProgress";
import { MemoTimingsPanelBlock } from "@/components/MemoTimings";
import { useFailedJobs, useQueueSummary } from "@/lib/queries";

export function BackgroundWorkPanel() {
  const qc = useQueryClient();
  const summary = useQueueSummary();
  const failed = useFailedJobs();
  const [busy, setBusy] = useState(false);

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
    <aside className="w-[280px] shrink-0 overflow-y-auto border-l border-border px-4 pt-[31px] pb-4">
      <h3 className="m-0 mb-1 text-[13px] font-medium">Background work</h3>
      <p className="m-0 mb-4 text-[12px] leading-[1.5] text-muted-foreground">
        Embeddings, titles and captions Tesseract is working through. Insights can only
        suggest from what has finished.
      </p>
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
