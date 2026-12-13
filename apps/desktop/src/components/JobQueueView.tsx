/**
 * The Job queue's two panels.
 *
 * Replaces a single table of `(job_type, status, count)` rows that sorted by type,
 * so one job type appeared twice, non-adjacently — `embed_text done 203` five rows
 * above `embed_text pending 4` — and the completed counts, which are history and the
 * least actionable thing here, dominated the panel by sheer magnitude.
 *
 * Two decisions carry the redesign:
 *
 * 1. **Active groups by status, not by type.** That is what keeps pending and done
 *    from ever sitting adjacent again, and it is also why a type that is both waiting
 *    and failed reads correctly: the two entries land in different labelled zones
 *    rather than as two lines of a flat list distinguished only by a status word.
 * 2. **Completed is a separate, recessed panel.** Physically apart, and quiet — no
 *    card fill, a dashed rule, muted text — so it reads as reference. It is not behind
 *    a disclosure: the counts are worth seeing, they are just never worth competing.
 *
 * Presentational on purpose. It takes rows and callbacks, so `BackgroundWorkPanel`
 * feeds it live queries while the visual suite's mock Vault feeds it fixtures — which
 * means what gets screenshotted is this component, not a lookalike.
 *
 * v0.30: it lives in a 280px aside on Insights now, not a full-width Settings page.
 * Nothing in it may assume width: a row that fits type, title and time on one line at
 * 700px leaves only the time at 280px.
 */
import { CheckCircle2, AlertTriangle, Clock, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { settingsCard } from "@/components/settings-ui";
import { jobLabel } from "@/lib/jobs";
import { cn } from "@/lib/utils";
import type { FailedJob, QueueRow } from "@/lib/api";

export interface JobQueueViewProps {
  rows: QueueRow[];
  failed: FailedJob[];
  onRetry: () => void;
  retrying: boolean;
}

/** Counts are read down a column, so they are tabular and never shrink. */
function Count({ children }: { children: number }) {
  return <span className="shrink-0 tabular-nums text-muted-foreground">{children}</span>;
}

function Zone({
  icon,
  title,
  count,
  tone,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  tone?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h4 className={cn("m-0 flex items-center gap-1.5 text-[12.5px] font-medium", tone)}>
        {icon}
        <span>{title}</span>
        <span className="ml-auto tabular-nums text-muted-foreground">{count}</span>
      </h4>
      {children}
    </section>
  );
}

/** One `label … count` line. The shared shape of every row in both panels. */
function Line({
  label,
  count,
  muted,
}: {
  label: string;
  count: number;
  muted?: boolean;
}) {
  return (
    <li className="flex items-baseline gap-3 text-[12.5px]">
      <span className={cn("min-w-0 flex-1 truncate", muted && "text-muted-foreground")}>
        {label}
      </span>
      <Count>{count}</Count>
    </li>
  );
}

export function JobQueueView({ rows, failed, onRetry, retrying }: JobQueueViewProps) {
  const of = (status: string) => rows.filter((r) => r.status === status && r.count > 0);
  const sum = (status: string) => of(status).reduce((n, r) => n + r.count, 0);

  const running = of("running");
  const waiting = of("pending");
  const done = [...of("done")].sort((a, b) => b.count - a.count);
  const failedCount = sum("failed");

  const nothingActive = !running.length && !waiting.length && !failed.length && !failedCount;

  return (
    <div className="space-y-3">
      <div className={settingsCard}>
        {nothingActive ? (
          // Not "Nothing queued" — that was the old empty state and it read as though
          // the feature were switched off. This says the work is finished.
          <p className="m-0 text-[13px] text-muted-foreground">
            Everything is up to date. New work appears here as it is queued.
          </p>
        ) : (
          <div className="space-y-4">
            {!!running.length && (
              <Zone
                icon={<Loader2 size={13} className="animate-spin" />}
                title="Running"
                count={sum("running")}
                tone="text-accent-text"
              >
                <ul className="m-0 mt-1.5 list-none space-y-1 p-0">
                  {running.map((r) => (
                    <Line key={r.jobType} label={jobLabel(r.jobType)} count={r.count} />
                  ))}
                </ul>
              </Zone>
            )}

            {!!waiting.length && (
              <Zone icon={<Clock size={13} />} title="Waiting" count={sum("pending")}>
                <ul className="m-0 mt-1.5 list-none space-y-1 p-0">
                  {waiting.map((r) => (
                    <Line key={r.jobType} label={jobLabel(r.jobType)} count={r.count} muted />
                  ))}
                </ul>
              </Zone>
            )}

            {/* v0.20.5 / ADR-0030: the reason, unprompted. This absorbs what used to be
                a separate "Failed jobs" card below the table — the same failure was
                described in two places, once as a bare count and once with its reason. */}
            {(!!failed.length || failedCount > 0) && (
              <Zone
                icon={<AlertTriangle size={13} />}
                title="Failed"
                count={failedCount || failed.length}
                tone="text-warn"
              >
                <p className="m-0 mt-1 text-[12px] leading-[1.45] text-muted-foreground">
                  These gave up after repeated attempts. Tesseract retries them once
                  automatically the next time it starts.
                </p>
                <ul className="m-0 mt-2 list-none space-y-2 p-0">
                  {failed.map((j) => (
                    <li key={j.id} className="text-[12.5px]">
                      <div className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {jobLabel(j.jobType)}
                        </span>
                        {/* Compact, but it keeps the time: the card this replaced
                            showed a full `toLocaleString`, and "which of today's
                            drains failed" is the question this answers. Date-only
                            would have quietly dropped that. */}
                        {j.lastFailedAt && (
                          <span className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
                            {new Date(j.lastFailedAt).toLocaleString(undefined, {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </span>
                        )}
                      </div>
                      {/* v0.30: its own line. This used to share the row above with
                          the type and the time, which was fine on a full-width
                          Settings page and left "W…" in the 280px Background work
                          panel — the Object's name, the one thing that says *which*
                          image failed, was the part that gave way. */}
                      {j.objectTitle && (
                        <div className="truncate text-[12px] text-muted-foreground">
                          {j.objectTitle}
                        </div>
                      )}
                      {/* A pre-v0.20.5 failure genuinely has no recorded reason. Say
                          that rather than inventing one. */}
                      <p className="m-0 mt-0.5 text-[12px] leading-[1.45] break-words text-warn first-letter:uppercase">
                        {j.lastError ??
                          "Reason not recorded — this job failed before Tesseract kept them."}
                      </p>
                    </li>
                  ))}
                </ul>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onRetry}
                  disabled={retrying}
                  className="mt-2.5"
                >
                  <RefreshCw /> {retrying ? "Retrying…" : "Retry failed jobs"}
                </Button>
              </Zone>
            )}
          </div>
        )}

        {!!done.length && (
          <div className="mt-4 border-t border-border pt-3.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium">
              <CheckCircle2 size={13} /> Completed
              <span className="ml-auto font-normal tabular-nums text-muted-foreground">{sum("done")}</span>
            </div>
            <ul className="m-0 list-none space-y-1 p-0">
              {done.map((r) => (
                <li
                  key={r.jobType}
                  className="flex items-baseline gap-3 text-[12.5px] text-muted-foreground"
                >
                  <span className="min-w-0 flex-1 truncate">{jobLabel(r.jobType)}</span>
                  <span className="shrink-0 tabular-nums">{r.count}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
