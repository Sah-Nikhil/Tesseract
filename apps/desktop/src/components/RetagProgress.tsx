/**
 * v0.31.23 — a re-tag run's bar, its Cancel, and what starts one.
 *
 * The run is a set of `suggest_tags` jobs in Rust (`sync::retag`); everything here reads
 * `useRetagProgress`, so the bar is the same in Settings → AI models and Insights →
 * Background work, and survives leaving either screen or restarting the app.
 *
 * **The bar is not on the Inbox.** The work pill counts these jobs like any other and
 * never animates (apps/desktop/CLAUDE.md § The two pills); a filling bar there would be
 * movement on the surface that must not move.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleStop } from "lucide-react";
import { toast } from "sonner";

import * as api from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { invalidateObjectViews, invalidateQueueViews, useRetagProgress, useStartRetag } from "@/lib/queries";
import {
  cancelledMessage,
  fmtEstimate,
  finishedMessage,
  markCancelled,
  retagLabel,
  retagPercent,
  runEnded,
  startFailedMessage,
  startedMessage,
} from "@/lib/retagRun";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { settingsCard } from "@/components/settings-ui";

/** How long a finished run's bar stays at 100% before it goes. */
const LINGER_MS = 1500;

/** Tags written by a run reach every tag view. */
function invalidateTagViews(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ["objectTags"] });
  invalidateObjectViews(qc);
}

/**
 * The run to draw, if any: the one going, or for `LINGER_MS` the one that just ended
 * on its own, at 100% (exit criterion 7: it reaches 100% and disappears).
 */
export function useRetagBar() {
  const qc = useQueryClient();
  const { data } = useRetagProgress();
  const prev = useRef<api.RetagProgress | null | undefined>(undefined);
  const [linger, setLinger] = useState<api.RetagProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const ended = runEnded(prev.current, data);
    prev.current = data;
    if (!ended) return;
    setLinger(ended);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLinger(null), LINGER_MS);
  }, [data]);

  const active = data?.active ? data : null;
  const shown = active ?? linger;

  const cancel = async () => {
    if (!active) return;
    setCancelling(true);
    try {
      // No "are you sure?": Cancel keeps what is done, so nothing is lost (the plan).
      markCancelled(active.startedAt);
      const c = await api.cancelRetag();
      toast(cancelledMessage(c));
      invalidateTagViews(qc);
    } catch (e) {
      toast.error(`Couldn't cancel: ${String(e)}`);
    } finally {
      setCancelling(false);
      void qc.invalidateQueries({ queryKey: ["retagProgress"] });
      invalidateQueueViews(qc);
    }
  };

  return { shown, active: !!active, cancel, cancelling };
}

/** The bar and its "Re-tagging · 40%" line. Same track and fill as a model download. */
export function RetagBar({ progress, className }: { progress: api.RetagProgress; className?: string }) {
  const pct = retagPercent(progress);
  const finished = progress.done + progress.failed;
  return (
    <div className={className} title={`${finished} of ${progress.total} Objects`}>
      <Progress value={pct} aria-label="Re-tagging" />
      <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">{retagLabel(progress)}</div>
    </div>
  );
}

export function RetagCancelButton({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground hover:text-destructive"
      onClick={onClick}
      disabled={disabled}
      title="Stop re-tagging. What is done keeps its new tags; the rest keep theirs."
    >
      <CircleStop /> Cancel
    </Button>
  );
}

/** Insights → Background work: the run, above the queue, while there is one. */
export function RetagPanelBlock() {
  const bar = useRetagBar();
  if (!bar.shown) return null;
  return (
    <div className={cn(settingsCard, "mb-3")} data-testid="retag-progress">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium">Rebuilding AI tags</span>
        {bar.active && <RetagCancelButton onClick={() => void bar.cancel()} disabled={bar.cancelling} />}
      </div>
      <RetagBar progress={bar.shown} />
    </div>
  );
}

/**
 * Mounted once (App.tsx): the toast when a run ends on its own, whichever screen is
 * open, and the tag views refreshed with what the run wrote.
 */
export function useRetagRunWatcher() {
  const qc = useQueryClient();
  const { data } = useRetagProgress();
  const prev = useRef<api.RetagProgress | null | undefined>(undefined);
  useEffect(() => {
    const ended = runEnded(prev.current, data);
    prev.current = data;
    if (!ended) return;
    invalidateTagViews(qc);
    invalidateQueueViews(qc);
    toast.success(finishedMessage(ended));
  }, [data, qc]);
}

/**
 * Re-tag named Objects (Search's and Timeline's ticked rows, a card). With `confirm`,
 * it first says how many can be re-tagged and how long that takes; a card's "Re-tag" is
 * one Object and asks nothing (the plan: "same job, no dialog"). Resolves `true` once
 * the jobs are queued, so a caller can leave its selection mode; `false` when nothing
 * started (cancelled, nothing eligible, or an error, which it has already reported).
 */
export function useRetagObjects() {
  const start = useStartRetag();
  return async (ids: string[], { confirm }: { confirm: boolean }): Promise<boolean> => {
    if (ids.length === 0) return false;
    const scope: api.RetagScope = { kind: "objects", ids };
    try {
      if (confirm) {
        const p = await api.retagPreview(scope);
        if (p.objects === 0) {
          toast(startedMessage({ objects: 0, skipped: ids.length }));
          return false;
        }
        const n = p.objects;
        const ok = await confirmAction({
          title: `Re-tag ${n} ${n === 1 ? "Object" : "Objects"}?`,
          description: `Redoes the tags Tesseract added, in the background (${fmtEstimate(n, p.secondsPerObject)}). Tags you added or imported stay.`,
          okLabel: "Re-tag",
        });
        if (!ok) return false;
      }
      toast(startedMessage(await start.mutateAsync(scope)));
      return true;
    } catch (e) {
      toast.error(startFailedMessage(e));
      return false;
    }
  };
}
