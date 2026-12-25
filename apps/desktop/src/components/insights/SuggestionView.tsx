import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Insight } from "@tesseract/shared";
import { useApproveInsight, useDismissInsight } from "../../lib/queries";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Connection, FolderTag, ImportedFolder, LookAlikes, TwinTags, type KindProps } from "./kinds";

function Kind(props: KindProps): ReactNode {
  switch (props.insight.kind) {
    case "duplicate":
      return <LookAlikes {...props} />;
    case "relationship_suggestion":
      return <Connection {...props} />;
    case "collection_tag":
      return <FolderTag {...props} />;
    case "tag_duplicate":
      return <TwinTags {...props} />;
    case "import_placement":
      return <ImportedFolder {...props} />;
    default:
      return null; // `collection_suggestion` never fires
  }
}

/** Left and Right belong to whatever has the focus when it uses them itself: a field, a menu, a
 *  tab, a choice, or a side panel. */
const USES_ARROWS =
  "input, textarea, select, aside, [contenteditable=true], [role=tab], [role=combobox], [role=radio], [role=slider], [role=listbox], [role=menu], [role=dialog], [role=alertdialog]";

/**
 * v0.40.4: one suggestion, with its answers and the arrows to the ones beside it. It fills the
 * space it is given and measures that space itself, so it works as a whole page and as a pane
 * beside a list.
 *
 * It sends the answer, but does not wait for it: an answered suggestion leaves the list at once
 * and this shows the next. `onAnswered` therefore gets the answer still on its way. If it fails,
 * the list has the suggestion back, and the owner shows it again with `failed`.
 */
export function SuggestionView({
  insight,
  failed,
  onPrevious,
  onNext,
  arrows = true,
  onAnswered,
  onOpenObject,
}: {
  insight: Insight;
  failed?: boolean;
  /** Left out when there is nothing to go to; both arrows go away then. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** Whether to draw the two arrows. The Left and Right keys work either way. */
  arrows?: boolean;
  onAnswered: (insight: Insight, sent: Promise<unknown>) => void;
  onOpenObject: (id: string) => void;
}) {
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const [choosingId, setChoosingId] = useState<string | null>(null);
  const choosing = choosingId === insight.id;
  const stage = useRef<HTMLDivElement>(null);
  // Leaving a pair drops a merge that was being chosen: its card starts again without it.
  useLayoutEffect(() => () => setChoosingId(null), [insight.id]);

  // The next suggestion replaces the pressed button, which would drop the keyboard back to the
  // top of the page. It goes to the new suggestion instead, but only if it was in here. Not to an
  // answer: a second Enter would then answer something nobody has read yet.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const was = focused.current;
    if (!was || was.isConnected) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    stage.current?.focus();
  }, [insight.id]);

  const move = useRef<{ back?: () => void; on?: () => void }>({});
  useEffect(() => {
    move.current = choosing ? {} : { back: onPrevious, on: onNext };
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest(USES_ARROWS)) return;
      const go = e.key === "ArrowLeft" ? move.current.back : move.current.on;
      if (!go) return;
      e.preventDefault();
      go();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="@container flex min-h-full w-full flex-1 flex-col">
      {/* A little above the middle: more room under it than over it. */}
      <div className="mx-auto my-auto w-full max-w-212 pt-2 pb-10">
        <div
          ref={stage}
          key={insight.id}
          data-insight={insight.id}
          tabIndex={-1}
          role="group"
          aria-label="Suggestion"
          className="outline-none animate-in duration-200 fade-in-0 motion-reduce:animate-none"
          onFocusCapture={(e) => {
            focused.current = e.target;
          }}
          onBlurCapture={(e) => {
            // Left on purpose, not because it was taken off the page.
            if (e.target.isConnected && !e.relatedTarget) focused.current = null;
          }}
        >
          <Kind
            insight={insight}
            onOpenObject={onOpenObject}
            onApprove={(options) => onAnswered(insight, approve.mutateAsync({ id: insight.id, options }))}
            onDismiss={() => onAnswered(insight, dismiss.mutateAsync(insight.id))}
            onChoosing={(on) => setChoosingId(on ? insight.id : null)}
          />
          {failed && (
            <p role="alert" className="mt-3 mb-0 text-center text-sm text-destructive">
              Couldn't apply — try again.
            </p>
          )}
        </div>
        {/* Choosing what to merge puts a sentence here; the room for it is kept, so nothing moves. */}
        {!choosing && !arrows && <div className="mt-4 h-7" />}
        {arrows && onPrevious && onNext && !choosing && (
          <div className={cn("flex justify-center gap-1", failed ? "mt-2" : "mt-4")}>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Previous suggestion" onClick={onPrevious}>
              <ChevronLeft />
            </Button>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Next suggestion" onClick={onNext}>
              <ChevronRight />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
