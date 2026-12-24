/**
 * v0.30 (ADR-0045) — "what is happening right now", on the Inbox.
 *
 * The middle tier of three. The rail badge says *something needs me* from anywhere;
 * the Background work panel on Insights says *what exactly, and retry it*; this says
 * only what is in flight, on the surface the user spends the most time on.
 *
 * **Quiet when idle (D7).** Nothing is rendered when the queue is empty and nothing
 * has failed. The sync pill beside it earns permanence because a phone's state is
 * always meaningful — "no phone paired" is an answer. An empty queue is not: a
 * permanent "0 jobs" chip is noise on the Inbox.
 *
 * **It never animates.** `apps/desktop/CLAUDE.md` is explicit that a spinner in this
 * corner reads as the toolbar's Sync verb, and that is the mistake ADR-0042 spent a
 * paragraph avoiding for the phone pill. A count that changes on its own is already
 * movement; it does not need a spinner to say so.
 *
 * Inbox-only, through `CanvasSurface`'s `chrome` slot — outside the pan/zoom
 * transform, inside `.board`. ADR-0042's precedent and v0.17 D14's scoping rule.
 */
import { AlertTriangle, ListChecks } from "lucide-react";

import { useFailedJobs, useQueueSummary } from "@/lib/queries";

export function BackgroundWorkPill({ onOpenInsights }: { onOpenInsights: () => void }) {
  const summary = useQueueSummary();
  const failed = useFailedJobs();

  const rows = summary.data ?? [];
  const sum = (status: string) =>
    rows.filter((r) => r.status === status).reduce((n, r) => n + r.count, 0);

  const active = sum("running") + sum("pending");
  // `failed_jobs` rather than the summary's `failed` row: the panel and the rail
  // badge both count it this way, and a pill that disagreed with the badge above it
  // would be the exact confusion this phase exists to remove.
  const failedCount = failed.data?.length ?? 0;

  // D7. Also covers first paint: both queries start undefined, which reads as idle,
  // so nothing flashes on the way to a real answer.
  if (!active && !failedCount) return null;

  const broken = failedCount > 0;

  // **Both counts, side by side — never one number.** The exit criterion asks the pill
  // for running *and* failed, and showing them as two segments is not a violation of
  // D5 but the clearest expression of it: D5 forbids *adding* four failures to three
  // running jobs, because that seven describes nothing. A pill has room the 14px rail
  // badge does not, so where the badge has to pick one number by precedence, this can
  // say both and pick neither.
  //
  // "in progress" covers `running` + `pending` deliberately. A person looking at the
  // Inbox is asking "is there work outstanding", and a job that is queued but not yet
  // claimed is outstanding; the panel on Insights is where the two are separated,
  // because that is the surface with room to mean the distinction.
  const activeLabel = active ? `${active} in progress` : "";
  const failedLabel = failedCount ? `${failedCount} failed` : "";
  const label = [activeLabel, failedLabel].filter(Boolean).join(" · ");

  return (
    <button
      className="board-pill"
      title={
        broken
          ? `${label} — open Insights for the reason`
          : `${label} — Insights can only suggest from what has finished`
      }
      aria-label={`Background work: ${label}`}
      onClick={onOpenInsights}
    >
      {/* The glyph follows the failure, not the count: amber warning whenever anything
          is broken, checklist otherwise. Never a spinner — see the header. */}
      {broken ? (
        <AlertTriangle size={16} strokeWidth={1.9} style={{ color: "var(--warn)" }} />
      ) : (
        <ListChecks size={16} strokeWidth={1.9} />
      )}
      {/* Amber only on what failed: three jobs in progress aren't a warning. */}
      <span className="board-pill-label">
        {activeLabel}
        {activeLabel && failedLabel && " · "}
        {failedLabel && <span style={{ color: "var(--warn)" }}>{failedLabel}</span>}
      </span>
    </button>
  );
}
