import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Insight } from "@tesseract/shared";
import { AnimatedInspector } from "../components/Inspector";
import { BackgroundWorkPanel } from "../components/BackgroundWorkPanel";
import { EmptyFeedReason } from "../components/insights/EmptyFeedReason";
import { SuggestionList } from "../components/insights/SuggestionList";
import { SuggestionView } from "../components/insights/SuggestionView";
import { WorkStatus } from "../components/insights/WorkStatus";
import * as api from "../lib/api";
import { inOrder, involvesObject, pairOf, placeIn, stepIn, type Place } from "../lib/insightGroups";
import { useInsights } from "../lib/queries";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { cn } from "../lib/utils";

/** The narrowest place for the list and a pair side by side: the list's 256 px and two readable cards. */
const LIST_AND_PAIR_MIN = 840;

/**
 * v0.40.4: the suggestions by name on the left, one of them on the right. Where there is no room for
 * the list, or only one suggestion, the pair is alone, with arrows to the others.
 */
function Feed({
  filterObjectId,
  startWithImports,
  status,
  onOpenObject,
  onShowWork,
}: {
  filterObjectId: string | null;
  startWithImports: boolean;
  /** What the background work is doing, in the pair's top right corner. */
  status: ReactNode;
  onOpenObject: (id: string) => void;
  onShowWork: () => void;
}) {
  const qc = useQueryClient();
  // Read here, not passed in: when an answer fails, the suggestion is back in the cache before
  // this renders again, and an older list from the parent would skip over it.
  const insights = inOrder(
    (useInsights().data ?? []).filter((i) => !filterObjectId || involvesObject(i, filterObjectId)),
  );

  const [at, setAt] = useState<Place>(() => {
    const index = startWithImports ? insights.findIndex((i) => i.kind === "import_placement") : -1;
    return index < 0 ? { id: "", index: 0 } : { id: insights[index].id, index };
  });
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
  const noRoom = useNarrow(rootRef, LIST_AND_PAIR_MIN);
  const answeredHere = useRef(false);
  const empty = place === null;
  useLayoutEffect(() => {
    if (!answeredHere.current || document.activeElement !== document.body) return;
    rootRef.current?.querySelector<HTMLElement>("[data-insight], [data-empty]")?.focus();
  }, [empty]);

  /** Counts every click and key in here, to know whether anything was done since an answer. */
  const touches = useRef(0);
  const touched = () => {
    touches.current++;
  };

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const answered = async (insight: Insight, sent: Promise<unknown>) => {
    const before = touches.current;
    const index = insights.findIndex((i) => i.id === insight.id);
    answeredHere.current = true;
    setFailedId(null);
    try {
      await sent;
    } catch {
      // The queries hook has put the suggestion back. Show it again, saying why it is still here;
      // and ask for the real list, since what came back is the list from before the answer.
      const show = () => {
        setAt({ id: insight.id, index });
        setFailedId(insight.id);
      };
      // Already on with another one: swapping it away would put the next click on the wrong pair.
      if (gone.current) toast.error("An answer in Insights couldn't be applied.");
      else if (touches.current === before) show();
      else toast.error("An answer couldn't be applied.", {
          // Pressed after leaving Insights, it has nothing to show it in.
          action: { label: "Show", onClick: () => !gone.current && show() },
        });
      void qc.invalidateQueries({ queryKey: ["insights"] });
    }
  };

  const step = (by: 1 | -1) => () => place && setAt(stepIn(insights, place.index, by));
  const several = insights.length > 1;
  const listed = several && !noRoom;

  return (
    <div ref={rootRef} onPointerDownCapture={touched} onKeyDownCapture={touched} className="flex h-full min-w-0 flex-1">
      {place && listed && (
        <SuggestionList
          insights={insights}
          currentId={place.id}
          onPick={(id) => setAt({ id, index: insights.findIndex((i) => i.id === id) })}
        />
      )}
      <Pane status={status}>
      {place ? (
        <SuggestionView
          insight={insights[place.index]}
          failed={failedId === place.id}
          onPrevious={several ? step(-1) : undefined}
          onNext={several ? step(1) : undefined}
          arrows={!listed}
          onAnswered={(insight, sent) => void answered(insight, sent)}
          onOpenObject={onOpenObject}
        />
      ) : (
        <EmptyFeedReason filtered={filterObjectId !== null} onShowWork={onShowWork} />
      )}
      </Pane>
    </div>
  );
}

/** The part that shows one suggestion, or says why there is none. */
function Pane({ status, children }: { status: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1 overflow-y-auto px-6 pt-7 pb-6">
      <div className="mx-auto flex min-h-full max-w-212 flex-col">
        <div className="flex min-h-5 shrink-0 justify-end">{status}</div>
        {children}
      </div>
    </div>
  );
}

/** Suggestions only (ADR-0003): nothing here changes an Object or a Tag until it is approved.
 *  Has its own Inspector, like `Board.tsx`, so a card's title opens it in place. */
export default function Insights({
  filterObjectId = null,
  start,
}: {
  filterObjectId?: string | null;
  /** With Background work open, for someone who pressed "7 failed"; or on the first import. */
  start?: "work" | "imports";
}) {
  const insightsQ = useInsights();
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [workOpen, setWorkOpen] = useState(start === "work");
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

  const status = <WorkStatus buttonRef={statusRef} open={workOpen} onToggle={workOpen ? closeWork : showWork} />;

  return (
    <div ref={rootRef} className="relative flex h-full">
      {/* The screen has no visible title; this names it for a screen reader. */}
      <h1 className="sr-only">Insights</h1>
      {insightsQ.isPending ? (
        <Pane status={status}>
          <div className="my-auto pb-12 text-center text-base text-muted-foreground">Loading…</div>
        </Pane>
      ) : insightsQ.isError && !insightsQ.data ? (
        // Not `EmptyFeedReason`: that would call a feed that never loaded an empty one.
        <Pane status={status}>
          <div role="alert" className="my-auto pb-12 text-center text-base text-destructive">
            Couldn't load your suggestions — leave Insights and come back to try again.
          </div>
        </Pane>
      ) : (
        // Keyed, so one Object's suggestions don't start where the whole feed was left.
        <Feed
          key={filterObjectId ?? "all"}
          filterObjectId={filterObjectId}
          startWithImports={start === "imports"}
          status={status}
          onOpenObject={openObject}
          onShowWork={showWork}
        />
      )}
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
