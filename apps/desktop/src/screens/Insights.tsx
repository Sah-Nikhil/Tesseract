import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Insight } from "@tesseract/shared";
import { AnimatedInspector } from "../components/Inspector";
import { BackgroundWorkPanel } from "../components/BackgroundWorkPanel";
import { EmptyFeedReason } from "../components/insights/EmptyFeedReason";
import { SuggestionView } from "../components/insights/SuggestionView";
import { WorkStatus } from "../components/insights/WorkStatus";
import * as api from "../lib/api";
import { inOrder, involvesObject, pairOf, placeIn, stepIn, type Place } from "../lib/insightGroups";
import { useInsights } from "../lib/queries";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { cn } from "../lib/utils";

/**
 * v0.40.4: the suggestions, one at a time. The list before it ("the outside") is still being
 * designed, so for now this goes through every suggestion there is, kind by kind.
 */
function Feed({
  filterObjectId,
  onOpenObject,
  onShowWork,
}: {
  filterObjectId: string | null;
  onOpenObject: (id: string) => void;
  onShowWork: () => void;
}) {
  const qc = useQueryClient();
  // Read here, not passed in: when an answer fails, the suggestion is back in the cache before
  // this renders again, and an older list from the parent would skip over it.
  const insights = inOrder(
    (useInsights().data ?? []).filter((i) => !filterObjectId || involvesObject(i, filterObjectId)),
  );

  const [at, setAt] = useState<Place>({ id: "", index: 0 });
  const [failedId, setFailedId] = useState<string | null>(null);
  const place = placeIn(insights, at);
  if (place && (place.id !== at.id || place.index !== at.index)) setAt(place);

  // The Objects of the next suggestion are read ahead, so it appears whole instead of as "…".
  const next = place && insights.length > 1 ? insights[stepIn(insights, place.index, 1).index] : null;
  const ahead = next ? pairOf(next).join(" ") : "";
  useEffect(() => {
    for (const id of ahead.split(" ").filter(Boolean)) {
      void qc.prefetchQuery({ queryKey: ["object", id], queryFn: () => api.getObject(id), staleTime: 60_000 });
    }
  }, [qc, ahead]);

  // Answering the last one, or its answer failing, swaps the whole view, and the keyboard with it.
  const rootRef = useRef<HTMLDivElement>(null);
  const answeredHere = useRef(false);
  const empty = place === null;
  useLayoutEffect(() => {
    if (!answeredHere.current || document.activeElement !== document.body) return;
    rootRef.current?.querySelector<HTMLElement>("[data-insight], [data-empty]")?.focus();
  }, [empty]);

  const answered = async (insight: Insight, sent: Promise<unknown>) => {
    const index = insights.findIndex((i) => i.id === insight.id);
    answeredHere.current = true;
    setFailedId(null);
    try {
      await sent;
    } catch {
      // The queries hook has put the suggestion back. Show it again, saying why it is still here;
      // and ask for the real list, since what came back is the list from before the answer.
      setAt({ id: insight.id, index });
      setFailedId(insight.id);
      void qc.invalidateQueries({ queryKey: ["insights"] });
    }
  };

  const step = (by: 1 | -1) => () => place && setAt(stepIn(insights, place.index, by));
  const several = insights.length > 1;

  return (
    <div ref={rootRef} className="flex flex-1 flex-col">
      {place ? (
        <SuggestionView
          insight={insights[place.index]}
          failed={failedId === place.id}
          onPrevious={several ? step(-1) : undefined}
          onNext={several ? step(1) : undefined}
          onAnswered={(insight, sent) => void answered(insight, sent)}
          onOpenObject={onOpenObject}
        />
      ) : (
        <EmptyFeedReason filtered={filterObjectId !== null} onShowWork={onShowWork} />
      )}
    </div>
  );
}

/** Suggestions only (ADR-0003): nothing here changes an Object or a Tag until it is approved.
 *  Has its own Inspector, like `Board.tsx`, so a card's title opens it in place. */
export default function Insights({
  filterObjectId = null,
  startWithWork = false,
}: {
  filterObjectId?: string | null;
  /** Open Background work at once: the user came from "7 failed". */
  startWithWork?: boolean;
}) {
  const insightsQ = useInsights();
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [workOpen, setWorkOpen] = useState(startWithWork);
  const rootRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLButtonElement>(null);
  const narrow = useNarrow(rootRef, THREE_COLUMNS_MIN);

  // One side panel at a time: two would leave the pair too narrow to read.
  const showWork = () => {
    setInspectorId(null);
    setWorkOpen(true);
  };
  const openObject = (id: string) => {
    setWorkOpen(false);
    setInspectorId(id);
  };
  const closeWork = () => {
    setWorkOpen(false);
    statusRef.current?.focus();
  };

  return (
    <div ref={rootRef} className="relative flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto px-6 pt-7 pb-6">
        <div className="mx-auto flex min-h-full max-w-212 flex-col">
          {/* The screen has no visible title; this names it for a screen reader. */}
          <h1 className="sr-only">Insights</h1>
          <div className="flex min-h-5 shrink-0 justify-end">
            <WorkStatus buttonRef={statusRef} open={workOpen} onToggle={workOpen ? closeWork : showWork} />
          </div>
          {insightsQ.isPending ? (
            <div className="my-auto pb-12 text-center text-base text-muted-foreground">Loading…</div>
          ) : insightsQ.isError && !insightsQ.data ? (
            // Not `EmptyFeedReason`: that would call a feed that never loaded an empty one.
            <div role="alert" className="my-auto pb-12 text-center text-base text-destructive">
              Couldn't load your suggestions — leave Insights and come back to try again.
            </div>
          ) : (
            // Keyed, so one Object's suggestions don't start where the whole feed was left.
            <Feed
              key={filterObjectId ?? "all"}
              filterObjectId={filterObjectId}
              onOpenObject={openObject}
              onShowWork={showWork}
            />
          )}
        </div>
      </div>
      {/* v0.40.4: closed until asked for, and over the content where there is no room beside it. */}
      {workOpen && (
        <BackgroundWorkPanel
          onClose={closeWork}
          className={cn(narrow && "absolute inset-y-0 right-0 z-20 shadow-lg")}
        />
      )}
      <AnimatedInspector
        open={inspectorId !== null}
        objectId={inspectorId}
        onClose={() => setInspectorId(null)}
        onNavigate={(peer) => setInspectorId(peer.id)}
      />
    </div>
  );
}
