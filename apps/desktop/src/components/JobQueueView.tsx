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
 * 2. **Completed is a separate, recessed panel.** Physically apart and quiet, so it reads
 *    as reference. Past a few job types it is one line with the total, and opens on a click.
 *
 * v0.40.4: failures are one line per *reason*, in plain words, with a count; each opens to
 * the Objects it hit and the original text. Seven failures with their full text pushed
 * everything else off the panel. The reason itself is still there unprompted (ADR-0030),
 * and one failure on its own is shown in full, with nothing to click.
 *
 * Presentational on purpose. It takes rows and callbacks, so `BackgroundWorkPanel`
 * feeds it live queries while the visual suite's mock Vault feeds it fixtures — which
 * means what gets screenshotted is this component, not a lookalike.
 *
 * v0.30: it lives in a 280px aside on Insights now, not a full-width Settings page.
 * Nothing in it may assume width: a row that fits type, title and time on one line at
 * 700px leaves only the time at 280px.
 */
import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Clock, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { settingsCard } from "@/components/settings-ui";
import { failureReason, groupFailures, type FailureGroup } from "@/lib/failureReasons";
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
      <h4 className={cn("m-0 flex items-center gap-2 text-base font-medium", tone)}>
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
    <li className="flex items-baseline gap-3 text-base">
      <span className={cn("min-w-0 flex-1 truncate", muted && "text-muted-foreground")}>
        {label}
      </span>
      <Count>{count}</Count>
    </li>
  );
}

/** The arrow every line that opens starts with. */
function Chevron({ open }: { open: boolean }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return <Icon size={16} className="shrink-0 text-muted-foreground" />;
}

/** The whole line is the button, and it lines up with the lines that don't open. */
const disclosure =
  "flex w-full items-start gap-1.5 rounded-md text-left text-base outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40";

/** The time a job failed. Compact, but it keeps the hour: "which of today's drains failed" is
 *  the question it answers. */
function failedAt(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The text the failure was recorded with. Small and quiet: the plain words are above it. */
function TechnicalText({ children }: { children: string }) {
  return <p className="m-0 mt-1 text-xs break-words text-muted-foreground">{children}</p>;
}

/** The original text, when the line above doesn't already say exactly that. */
const technicalText = (job: FailedJob, label: string) =>
  job.lastError && job.lastError.trim() !== label ? job.lastError.trim() : null;

/** One failure on its own: what, when, which Object and why, with nothing to open. */
function SingleFailure({ job }: { job: FailedJob }) {
  const { label } = failureReason(job.lastError);
  const technical = technicalText(job, label);
  return (
    <div className="mt-3 text-base">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{jobLabel(job.jobType)}</span>
        {job.lastFailedAt && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{failedAt(job.lastFailedAt)}</span>
        )}
      </div>
      {/* v0.30: its own line. Beside the type and the time, the 280px panel left it "W…",
          and it is the one thing that says *which* image failed. */}
      {job.objectTitle && (
        <div className="truncate text-sm text-muted-foreground" title={job.objectTitle}>
          {job.objectTitle}
        </div>
      )}
      <p className="m-0 mt-0.5 text-sm break-words text-warn first-letter:uppercase">{label}</p>
      {technical && <TechnicalText>{technical}</TechnicalText>}
    </div>
  );
}

/** How many of a group's jobs show at once: one broken model can fail hundreds. */
const JOBS_PAGE = 10;

/** Every failure with one reason: the reason and a count, opening to the Objects it hit. */
function FailureGroupRow({ group }: { group: FailureGroup }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(JOBS_PAGE);
  const types = [...new Set(group.jobs.map((j) => jobLabel(j.jobType)))];
  const texts = new Set(group.jobs.map((j) => technicalText(j, group.label)));
  // Usually every job says the same thing word for word; then it is said once.
  const shared = texts.size === 1 ? [...texts][0] : null;
  const left = group.jobs.length - limit;

  return (
    <li>
      <button type="button" className={disclosure} aria-expanded={open} onClick={() => setOpen(!open)}>
        {/* As tall as the text's first line, so the arrow stays beside it when a reason wraps. */}
        <span className="flex h-lh items-center">
          <Chevron open={open} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words first-letter:uppercase">{group.label}</span>
          {/* A reason two kinds of work share ("The file is missing") says which kinds. */}
          {types.length > 1 && <span className="block text-sm text-muted-foreground">{types.join(", ")}</span>}
        </span>
        <Count>{group.jobs.length}</Count>
      </button>
      {open && (
        <div className="mt-1.5 mb-1 ml-5.5">
          {types.length === 1 && <div className="mb-1 text-xs text-muted-foreground">{types[0]}</div>}
          <ul className="m-0 list-none space-y-2 p-0">
            {group.jobs.slice(0, limit).map((j) => {
              const technical = shared ? null : technicalText(j, group.label);
              return (
                <li key={j.id} className="text-sm">
                  {j.objectTitle && (
                    <div className="truncate" title={j.objectTitle}>
                      {j.objectTitle}
                    </div>
                  )}
                  {/* The kind of work is said once above when it is the same for all of them:
                      beside the time it wrapped every row onto a third line. */}
                  <div className="text-xs text-muted-foreground">
                    {[types.length > 1 && jobLabel(j.jobType), j.lastFailedAt && failedAt(j.lastFailedAt)]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {technical && <TechnicalText>{technical}</TechnicalText>}
                </li>
              );
            })}
          </ul>
          {left > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="mt-1 -ml-2 font-normal text-muted-foreground"
              onClick={() => setLimit(limit + JOBS_PAGE)}
            >
              Show {Math.min(left, JOBS_PAGE)} more
            </Button>
          )}
          {shared && (
            <div className="mt-2">
              <TechnicalText>{shared}</TechnicalText>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** Up to this many finished job types are simply listed; more fold behind their total. */
const COMPLETED_INLINE_MAX = 3;

function Completed({ done, total }: { done: QueueRow[]; total: number }) {
  const [open, setOpen] = useState(false);
  const folds = done.length > COMPLETED_INLINE_MAX;
  const title = (
    <>
      <CheckCircle2 size={16} className="shrink-0" /> Completed
      {folds && <Chevron open={open} />}
      <span className="ml-auto font-normal tabular-nums text-muted-foreground">{total}</span>
    </>
  );
  return (
    <div className="mt-4 border-t border-border pt-3">
      <h4 className="m-0 text-base font-medium">
        {folds ? (
          <button
            type="button"
            className={cn(disclosure, "items-center gap-2")}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {title}
          </button>
        ) : (
          <span className="flex items-center gap-2">{title}</span>
        )}
      </h4>
      {(open || !folds) && (
        <ul className="m-0 mt-2 list-none space-y-1.5 p-0">
          {done.map((r) => (
            <Line key={r.jobType} label={jobLabel(r.jobType)} count={r.count} muted />
          ))}
        </ul>
      )}
    </div>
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
          <p className="m-0 text-base text-muted-foreground">
            Everything is up to date. New work appears here as it is queued.
          </p>
        ) : (
          <div className="space-y-5">
            {!!running.length && (
              <Zone
                icon={<Loader2 size={16} className="animate-spin" />}
                title="Running"
                count={sum("running")}
                tone="text-accent-text"
              >
                <ul className="m-0 mt-2 list-none space-y-1.5 p-0">
                  {running.map((r) => (
                    <Line key={r.jobType} label={jobLabel(r.jobType)} count={r.count} />
                  ))}
                </ul>
              </Zone>
            )}

            {!!waiting.length && (
              <Zone icon={<Clock size={16} />} title="Waiting" count={sum("pending")}>
                <ul className="m-0 mt-2 list-none space-y-1.5 p-0">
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
                icon={<AlertTriangle size={16} />}
                title="Failed"
                count={failedCount || failed.length}
                tone="text-warn"
              >
                <p className="m-0 mt-1 text-sm text-pretty text-muted-foreground">
                  Retried once at the next start.
                </p>
                {failed.length === 1 ? (
                  <SingleFailure job={failed[0]} />
                ) : (
                  <ul className="m-0 mt-3 list-none space-y-1.5 p-0">
                    {groupFailures(failed).map((g) => (
                      <FailureGroupRow key={g.key} group={g} />
                    ))}
                  </ul>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onRetry}
                  disabled={retrying}
                  className="mt-3"
                >
                  <RefreshCw /> {retrying ? "Retrying…" : "Retry failed jobs"}
                </Button>
              </Zone>
            )}
          </div>
        )}

        {!!done.length && <Completed done={done} total={sum("done")} />}
      </div>
    </div>
  );
}
