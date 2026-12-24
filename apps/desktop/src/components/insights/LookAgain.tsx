import { toast } from "sonner";
import { useRescanInsights } from "../../lib/queries";
import { quietLink } from "./quiet";

/** Scan for suggestions now, instead of after the next Sync. */
export function LookAgain() {
  const rescan = useRescanInsights();
  return (
    <button
      type="button"
      className={quietLink}
      disabled={rescan.isPending}
      onClick={() =>
        rescan.mutate(undefined, {
          onSuccess: (n) =>
            toast.success(n === 0 ? "No new suggestions." : `${n} new suggestion${n === 1 ? "" : "s"}.`),
          onError: () => toast.error("Couldn't look for suggestions — try again."),
        })
      }
    >
      {rescan.isPending ? "Looking…" : "Look again"}
    </button>
  );
}
