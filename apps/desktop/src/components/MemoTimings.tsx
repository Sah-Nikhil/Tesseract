/**
 * v0.31.31 (ADR-0054) — timings for memos transcribed before v0.31.31: the Settings row's
 * dialog (how many memos, how much audio, about how long), the run's bar and Cancel, and
 * its block in Insights → Background work. The same shape as the re-tag run
 * (`RetagProgress.tsx`): everything reads `useMemoTimingsProgress`, so the bar survives
 * leaving the screen. Never started automatically.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleStop, Loader2 } from "lucide-react";
import { toast } from "sonner";

import * as api from "@/lib/api";
import { invalidateObjectViews, invalidateQueueViews, useMemoTimingsProgress, useStartMemoTimings } from "@/lib/queries";
import {
  timingsCancelledMessage,
  timingsFinishedMessage,
  timingsLabel,
  timingsPercent,
  timingsPreviewLine,
  timingsStartFailedMessage,
} from "@/lib/memoTimingsRun";
import { cn } from "@/lib/utils";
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
import { settingsCard } from "@/components/settings-ui";

const LINGER_MS = 1500;

/** The run that just ended on its own between two polls (as `retagRun.runEnded`). */
function runEnded(prev: api.TimingsProgress | null | undefined, next: api.TimingsProgress | null | undefined) {
  if (!prev?.active || !next || next.active || next.startedAt !== prev.startedAt) return null;
  return next;
}

/** The run to draw: the one going, or for a moment the one that just finished at 100%.
 *  Says when a run ends on its own (a cancelled one says so in Cancel's own toast). */
export function useMemoTimingsBar({ announce = false }: { announce?: boolean } = {}) {
  const qc = useQueryClient();
  const { data } = useMemoTimingsProgress();
  const prev = useRef<api.TimingsProgress | null | undefined>(undefined);
  const cancelledRun = useRef<number | null>(null);
  const [linger, setLinger] = useState<api.TimingsProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const ended = runEnded(prev.current, data);
    prev.current = data;
    if (!ended || ended.startedAt === cancelledRun.current) return;
    setLinger(ended);
    if (announce) {
      toast.success(timingsFinishedMessage(ended));
      invalidateObjectViews(qc);
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLinger(null), LINGER_MS);
  }, [data, announce, qc]);

  const active = data?.active ? data : null;
  const shown = active ?? linger;

  const cancel = async () => {
    if (!active) return;
    setCancelling(true);
    try {
      cancelledRun.current = active.startedAt;
      toast(timingsCancelledMessage(await api.cancelMemoTimings()));
      invalidateObjectViews(qc);
    } catch (e) {
      toast.error(`Couldn't cancel: ${String(e)}`);
    } finally {
      setCancelling(false);
      void qc.invalidateQueries({ queryKey: ["memoTimingsProgress"] });
      invalidateQueueViews(qc);
    }
  };

  return { shown, active: !!active, cancel, cancelling };
}

export function MemoTimingsBar({ progress, className }: { progress: api.TimingsProgress; className?: string }) {
  const finished = progress.timed + progress.skipped + progress.failed;
  return (
    <div className={className} title={`${finished} of ${progress.total} memos`}>
      <Progress value={timingsPercent(progress)} aria-label="Finding timings" />
      <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">{timingsLabel(progress)}</div>
    </div>
  );
}

export function MemoTimingsCancelButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground hover:text-destructive"
      onClick={onClick}
      disabled={disabled}
      title="Stop. Memos already timed keep their timings."
    >
      <CircleStop /> Cancel
    </Button>
  );
}

/** Insights → Background work: the run, while there is one. */
export function MemoTimingsPanelBlock() {
  const bar = useMemoTimingsBar();
  if (!bar.shown) return null;
  return (
    <div className={cn(settingsCard, "mb-3")} data-testid="memo-timings-progress">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium">Finding memo timings</span>
        {bar.active && <MemoTimingsCancelButton onClick={() => void bar.cancel()} disabled={bar.cancelling} />}
      </div>
      <MemoTimingsBar progress={bar.shown} />
    </div>
  );
}

/** Settings → AI models → Memo timings: what a run covers, before you start it. */
export function MemoTimingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const start = useStartMemoTimings();
  const preview = useQuery({
    queryKey: ["memoTimingsPreview"],
    queryFn: api.memoTimingsPreview,
    enabled: open,
  });
  const onStart = async () => {
    try {
      const q = await start.mutateAsync();
      toast(`Finding timings for ${q.memos} ${q.memos === 1 ? "memo" : "memos"} in the background.`);
      onOpenChange(false);
    } catch (e) {
      toast.error(timingsStartFailedMessage(e));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Find timings for older memos</DialogTitle>
          <DialogDescription>
            Runs each memo&apos;s recording through Whisper again, only to learn where its lines are, so you can
            click a line to play from there. The transcripts don&apos;t change, and edited ones are left out.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-[12px] text-muted-foreground tabular-nums" aria-live="polite" data-testid="timings-estimate">
            {preview.data ? timingsPreviewLine(preview.data) : preview.isError ? "Couldn't count the memos" : "Counting…"}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void onStart()}
              disabled={!preview.data || preview.data.memos === 0 || start.isPending}
            >
              {start.isPending && <Loader2 className="animate-spin" />}
              Start
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
