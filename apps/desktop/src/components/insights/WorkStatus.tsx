import type { RefObject } from "react";
import { useFailedJobs, useQueueSummary } from "../../lib/queries";
import { quietLink } from "./quiet";

/**
 * v0.40.4: the corner of the Insights screen that opens Background work. What broke comes before
 * what is still going, and the two are never added together (ADR-0045). Nothing at all when
 * there is neither, unless the panel is open: closing it returns the keyboard here.
 */
export function WorkStatus({
  buttonRef,
  open,
  onToggle,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onToggle: () => void;
}) {
  const summary = useQueueSummary();
  const failedCount = useFailedJobs().data?.length ?? 0;
  const active = (summary.data ?? [])
    .filter((r) => r.status === "running" || r.status === "pending")
    .reduce((n, r) => n + r.count, 0);

  const label =
    failedCount > 0 ? `${failedCount} didn't finish` : active > 0 ? `${active} in progress` : open ? "All done" : null;
  if (!label) return null;
  return (
    <button
      ref={buttonRef}
      type="button"
      className={quietLink}
      aria-expanded={open}
      title="Background work"
      onClick={onToggle}
    >
      {label}
    </button>
  );
}
