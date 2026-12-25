import type { ReactNode } from "react";
import { useFailedJobs, useQueueSummary } from "../../lib/queries";
import { LookAgain } from "./LookAgain";
import { quietLink } from "./quiet";

/**
 * v0.30 (ADR-0045): the empty feed, saying which kind of empty it is.
 *
 * "No suggestions" has two readings: the scan ran and found nothing, or nothing has been scanned
 * yet. So it is one of three sentences, in this order: something broke, something is still
 * waiting, or there is really nothing. "Look again" is only offered in the last one, the only
 * case where scanning again could help. The counts come from the same two queries as the status
 * in the corner and the Background work panel, so they can't disagree.
 */
export function EmptyFeedReason({ filtered, onShowWork }: { filtered: boolean; onShowWork: () => void }) {
  const summary = useQueueSummary();
  const failed = useFailedJobs();
  // Not known yet is not the same as nothing: say nothing until it is.
  if (summary.isPending || failed.isPending) return null;

  const active = (summary.data ?? [])
    .filter((r) => r.status === "running" || r.status === "pending")
    .reduce((n, r) => n + r.count, 0);
  const failedCount = failed.data?.length ?? 0;

  let sentence: string;
  let action: ReactNode = null;
  if (failedCount > 0) {
    sentence = `Nothing to suggest, but ${failedCount} background job${failedCount === 1 ? "" : "s"} didn't finish, so part of this Vault was never read.`;
    action = (
      <button type="button" className={quietLink} onClick={onShowWork}>
        See why
      </button>
    );
  } else if (active > 0) {
    sentence = `Nothing to suggest yet: ${active} item${active === 1 ? " is" : "s are"} still being processed.`;
  } else if (filtered) {
    sentence = "Nothing more to suggest about this item.";
  } else {
    // Only claimed when both counts are really known.
    sentence = summary.data && failed.data
      ? "Nothing to suggest right now. Everything in this Vault has been read."
      : "Nothing to suggest right now.";
    action = <LookAgain />;
  }

  return (
    <div data-empty tabIndex={-1} className="my-auto pb-12 text-center outline-none">
      <p className="mx-auto mt-0 mb-3 max-w-104 text-base text-balance text-muted-foreground">{sentence}</p>
      {action}
    </div>
  );
}
