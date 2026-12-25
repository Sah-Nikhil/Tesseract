import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  Clock,
  FolderPlus,
  LayoutGrid,
  List,
  ListChecks,
  Loader2,
  Search as SearchIcon,
  SearchX,
  Tags,
  TriangleAlert,
  X,
} from "lucide-react";
import type { FilterSpec, MatchTerm, TesseractObject } from "@tesseract/shared";
import {
  useAddSearchHistory,
  useFileAsCollection,
  useFolderOverview,
  useRunSearch,
  useSearchHistory,
} from "../lib/queries";
import { summarize } from "../lib/tiptap";
import { getObject, isNotFound } from "../lib/api";
import { onObjectsChanged } from "../lib/objectsChanged";
import { titleFor } from "../lib/objectTitle";
import { AnimatedInspector } from "../components/Inspector";
import FilterBar from "../components/FilterBar";
import TypeIcon from "../components/TypeIcon";
import { useRetagObjects } from "../components/RetagProgress";
import { cn, segmentedGroup, segmentedItem } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { objectTypeLabel } from "../lib/objectTypeLabel";

const BOARD_CAP = 50; // D9
const POOL_CAP = 300; // "complete ranked set" bound (List view), personal-vault scale

const CARD_W = 230;
const CARD_H = 134; // a two-line title (40) and snippet (36), the type row and p-3
const GAP = 16;
const MAX_COLS = 4;

function snippetFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).snippet;
  return o.aiSummary ?? "";
}
function typeLabel(o: TesseractObject): string {
  return objectTypeLabel(o.type);
}
/** How many cards fit beside each other in a screen this wide (its padding and scrollbar off). */
function columnsFor(width: number): number {
  return Math.max(1, Math.min(MAX_COLS, Math.floor((width - 60 + GAP) / (CARD_W + GAP))));
}
function gridPos(rank: number, cols: number): { x: number; y: number } {
  const col = rank % cols;
  const row = Math.floor(rank / cols);
  return { x: col * (CARD_W + GAP), y: row * (CARD_H + GAP) };
}

type ResultsMode = "idle" | "searching" | "none";

/** The three states the results region can be in before it has cards to draw.
 *  Split out because the old screen rendered one sentence for all three — a
 *  failed search, an empty Vault and a query with no matches were the same
 *  string, which is the defect `apps/desktop/CLAUDE.md` calls out for `onError`. */
function ResultsState({
  mode,
  query,
  hasFilters,
  onClearFilters,
}: {
  mode: ResultsMode;
  query: string;
  hasFilters: boolean;
  onClearFilters: () => void;
}) {
  if (mode === "searching") {
    return (
      <div className="flex flex-col items-center gap-3 text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
        <p className="text-base">Searching your Vault…</p>
      </div>
    );
  }

  if (mode === "none") {
    return (
      <Empty className="flex-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchX />
          </EmptyMedia>
          <EmptyTitle>{query ? <>No matches for “{query}”</> : "No matches"}</EmptyTitle>
          <EmptyDescription>
            Search covers titles, note bodies and transcripts. Try a broader phrase
            {hasFilters ? ", or loosen the filters." : "."}
          </EmptyDescription>
        </EmptyHeader>
        {hasFilters && (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onClearFilters}>
              <X /> Clear filters
            </Button>
          </EmptyContent>
        )}
      </Empty>
    );
  }

  return (
    <Empty className="flex-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchIcon />
        </EmptyMedia>
        <EmptyTitle>Search the Vault</EmptyTitle>
        <EmptyDescription>
          Type a query and press Enter. Results are ranked by meaning, not just keywords, then staged
          here so you can arrange the keepers and file them as a Collection.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export default function Search({
  initialQuery,
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
}: {
  initialQuery: string;
  onOpenNote: (id: string) => void;
  /** v0.17: open a Custom Canvas found here (ADR-0020). */
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. v0.31.31: with the words the keyword
   *  half matched in it, which the Memo View marks. */
  onOpenMemo: (id: string, highlight?: MatchTerm[]) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [ranQuery, setRanQuery] = useState("");
  const [hasSearched, setHasSearched] = useState(false);
  const [filter, setFilter] = useState<FilterSpec>({});
  const [results, setResults] = useState<TesseractObject[]>([]);
  const [vectorUsed, setVectorUsed] = useState(true);
  // v0.31.31: per result id, the words the keyword half matched (none for meaning/tag hits).
  const [keywordMatches, setKeywordMatches] = useState<Record<string, MatchTerm[]>>({});
  const [searching, setSearching] = useState(false);
  const [view, setView] = useState<"board" | "list">("board");
  const [included, setIncluded] = useState<Set<string>>(new Set());
  // List view hides its checkboxes until Select, like Timeline's Re-tag… and the Tags
  // tab's Select: always on, a long list read as a ticked-off checklist. Board view keeps
  // its card ticks, which are how you stage the board. File as Collection and Re-tag live
  // inside the mode in List view, so neither acts on a selection you can't see.
  const [listSelecting, setListSelecting] = useState(false);
  const showListPicks = view === "board" || listSelecting;
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  // v0.40: as many columns as the window has room for (always four before, so a small window
  // cut the third card). A resize lays the cards out again until one has been dragged: from
  // then on the arrangement is the user's.
  const rootRef = useRef<HTMLDivElement>(null);
  const cols = useRef(MAX_COLS);
  const arranged = useRef(false);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const next = columnsFor(el.clientWidth);
      if (next === cols.current) return;
      cols.current = next;
      if (!arranged.current) setPositions((prev) => new Map([...prev.keys()].map((id, i) => [id, gridPos(i, next)])));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [saveDialog, setSaveDialog] = useState(false);
  const [saveName, setSaveName] = useState("");

  const runSearch = useRunSearch();
  const addHistory = useAddSearchHistory();
  const historyQ = useSearchHistory();
  const fileAsCollection = useFileAsCollection();
  const overviewQ = useFolderOverview();
  const retagObjects = useRetagObjects(); // v0.31.23

  const inputRef = useRef<HTMLInputElement>(null);
  /** Which search is current, so a late reply can't land after ✕ or a newer search. */
  const searchSeq = useRef(0);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; sx: number; sy: number; startX: number; startY: number } | null>(null);

  const historyItems = historyQ.data ?? [];
  const historyVisible = historyOpen && historyItems.length > 0;

  // v0.36 fix round 5 (review: results stayed stale after a phone edit). The results are
  // this screen's own state, not a query, so `objects-changed` reaches them here: each shown
  // result the phone changed is re-read in place (order, picks and board positions kept);
  // one moved to the Trash or gone drops out. An event with no ids (a phone Sync) re-reads
  // them all. The ranking itself isn't re-run; run the search again for that.
  const resultsRef = useRef<TesseractObject[]>([]);
  useEffect(() => {
    resultsRef.current = results;
  }, [results]);
  // Fix round 7 (review r6, P2-3): reads can finish out of order. Each refresh of an object
  // takes a number; only the newest refresh of it may change its result, and only while the
  // same search is shown (`searchSeq`), so a slow older read never overwrites a newer one and
  // a read started for one search never edits (or removes from) the next.
  const refreshGen = useRef(new Map<string, number>());
  useEffect(
    () =>
      onObjectsChanged((ids) => {
        const shown = resultsRef.current;
        const stale = ids.length === 0 ? shown.map((o) => o.id) : shown.filter((o) => ids.includes(o.id)).map((o) => o.id);
        if (stale.length === 0) return;
        const seq = searchSeq.current;
        const gens = new Map(stale.map((id) => [id, (refreshGen.current.get(id) ?? 0) + 1] as const));
        for (const [id, gen] of gens) refreshGen.current.set(id, gen);
        // Fix round 6 (review r5, P2-4): only a confirmed "not found" (or a row in the Trash)
        // drops a result; any other failure keeps it as it was and says the refresh failed.
        type Read = { kind: "row"; row: TesseractObject | null } | { kind: "missing" } | { kind: "failed"; why: string };
        void Promise.all(
          stale.map((id) =>
            getObject(id).then(
              (row): [string, Read] => [id, { kind: "row", row }],
              (e: unknown): [string, Read] => (isNotFound(e) ? [id, { kind: "missing" }] : [id, { kind: "failed", why: String(e) }]),
            ),
          ),
        ).then((rows) => {
          if (seq !== searchSeq.current) return;
          const current = rows.filter(([id]) => refreshGen.current.get(id) === gens.get(id));
          if (current.length === 0) return;
          const fresh = new Map(current);
          const failed = current.filter(([, r]) => r.kind === "failed");
          if (failed.length > 0) {
            const why = (failed[0][1] as { why: string }).why;
            toast.error(
              `Couldn't refresh ${failed.length === 1 ? "a search result" : `${failed.length} search results`} after a phone change: ${why}`,
            );
          }
          setResults((cur) =>
            cur.flatMap((o) => {
              const r = fresh.get(o.id);
              if (!r || r.kind === "failed") return [o];
              if (r.kind === "missing" || !r.row || r.row.deletedAt != null) return [];
              return [{ ...o, ...r.row }];
            }),
          );
        });
      }),
    [],
  );

  const hasFilters = Boolean(
    filter.types?.length ||
      filter.tags?.length ||
      filter.collections?.length ||
      filter.dateFrom ||
      filter.dateTo,
  );

  // **`mutateAsync`, never `mutate(vars, { onSuccess })`.** React Query drops a call's
  // per-mutate callbacks when the observer has no listeners at the moment the response
  // lands: `MutationObserver.#notify` guards on `hasListeners()`, and `onUnsubscribe`
  // detaches the in-flight mutation outright (`addObserver` only runs inside `mutate`,
  // so re-subscribing does not re-attach it). `useMutation` subscribes through
  // `useSyncExternalStore`, whose subscription is torn down and rebuilt on mount under
  // StrictMode — and the only automatic search on this screen fires from the mount
  // effect below, so the Enter-from-the-popup path landed inside that window every
  // time. Neither callback ever ran: no results, no error, and `searching` stuck true,
  // i.e. "Searching…" on screen forever with the button disabled behind it. The promise
  // `mutateAsync` returns is the mutation's own and settles regardless of who listens.
  //
  // `f` is an explicit parameter rather than a read of `filter` because the two callers
  // that change the filter and re-run in one gesture (the chip row, "Clear filters")
  // would otherwise search with the pre-`setState` value. `record` is false for those
  // re-runs so adjusting a chip doesn't stack duplicate entries into the history list.
  const doSearch = async (q: string, f: FilterSpec = filter, record = true) => {
    const trimmed = q.trim();
    const seq = ++searchSeq.current;
    setSearching(true);
    setHasSearched(true);
    setRanQuery(trimmed);
    try {
      const r = await runSearch.mutateAsync({ query: trimmed, filter: f, limit: POOL_CAP });
      // A newer search, or ✕, happened while this one ran.
      if (seq !== searchSeq.current) return;
      setResults(r.results);
      setVectorUsed(r.vectorUsed);
      setKeywordMatches(r.keywordMatches ?? {});
      setIncluded(new Set(r.results.slice(0, BOARD_CAP).map((o) => o.id)));
      const posMap = new Map<string, { x: number; y: number }>();
      r.results.slice(0, BOARD_CAP).forEach((o, i) => posMap.set(o.id, gridPos(i, cols.current)));
      arranged.current = false;
      setPositions(posMap);
      if (trimmed && record) void addHistory.mutateAsync(trimmed).catch(() => {});
    } catch (e) {
      if (seq !== searchSeq.current) return;
      // The old `onError` cleared the flag and said nothing else, so a failed search
      // was indistinguishable from an empty one. `run_search` degrades to keyword-only
      // rather than erroring when the embedder is missing, so an error reaching here
      // is a real fault and worth a toast.
      setResults([]);
      toast.error(`Search failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  // Run once for the query carried over from the popup (Enter).
  const ranInitial = useRef(false);
  useEffect(() => {
    if (ranInitial.current) return;
    ranInitial.current = true;
    if (initialQuery.trim()) void doSearch(initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dismiss the history dropdown on a pointer-down anywhere outside the search box.
  // This replaces the full-viewport click-catcher the dropdown used to render, which
  // swallowed the first click on every other control in the header.
  useEffect(() => {
    if (!historyVisible) {
      setHistoryIndex(-1);
      return;
    }
    const onDown = (e: PointerEvent) => {
      if (!searchBoxRef.current?.contains(e.target as Node)) setHistoryOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [historyVisible]);

  const board = results.slice(0, BOARD_CAP);
  const boardIncluded = board.filter((o) => included.has(o.id));
  // What "File as Collection" will actually file. The old screen showed `included.size`
  // on the button but filed `boardIncluded` in Board view, so the count on the control
  // could disagree with the count in the confirmation and with what was written.
  const filingIds =
    view === "board"
      ? boardIncluded.map((o) => o.id)
      : results.filter((o) => included.has(o.id)).map((o) => o.id);
  const filingCount = filingIds.length;

  const openObject = (o: TesseractObject) => {
    if (o.type === "custom_canvas") onOpenCanvas(o.id);
    else if (o.type === "note") onOpenNote(o.id);
    else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
    else if (o.type === "voice_memo") onOpenMemo(o.id, keywordMatches[o.id]); // v0.18, v0.31.31
    else setInspectorId(o.id);
  };

  const toggleIncluded = (id: string) =>
    setIncluded((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const applyFilter = (next: FilterSpec) => {
    setFilter(next);
    if (hasSearched) void doSearch(ranQuery, next, false);
  };

  const clearFilters = () => applyFilter({});

  const runQuery = (q: string) => {
    setHistoryOpen(false);
    void doSearch(q);
  };

  const onQueryKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && historyItems.length > 0) {
      e.preventDefault();
      setHistoryOpen(true);
      setHistoryIndex((i) => Math.min(i + 1, historyItems.length - 1));
    } else if (e.key === "ArrowUp" && historyVisible) {
      e.preventDefault();
      setHistoryIndex((i) => Math.max(i - 1, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = historyVisible && historyIndex >= 0 ? historyItems[historyIndex] : null;
      if (picked) setQuery(picked);
      runQuery(picked ?? query);
    } else if (e.key === "Escape" && historyVisible) {
      e.preventDefault();
      setHistoryOpen(false);
    }
  };

  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = positions.get(id) ?? { x: 0, y: 0 };
    dragRef.current = { id, sx: e.clientX, sy: e.clientY, startX: p.x, startY: p.y };
    setDraggingId(id);
  };
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const x = d.startX + (e.clientX - d.sx);
      const y = d.startY + (e.clientY - d.sy);
      arranged.current = true;
      setPositions((prev) => new Map(prev).set(d.id, { x, y }));
    };
    const onUp = () => {
      dragRef.current = null;
      setDraggingId(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  // D8: default box placement — stack new Collections below existing content, no
  // "world center" concept here (unlike Board.tsx, this isn't a canvas the user is
  // looking at while saving).
  const nextBoxSpot = () => {
    const cols = overviewQ.data?.collections ?? [];
    const maxBottom = cols.reduce((m, c) => (c.canvasBox ? Math.max(m, c.canvasBox.y + c.canvasBox.h) : m), 0);
    return { x: 100, y: maxBottom + 80, w: 480, h: 360 };
  };

  const openSaveDialog = () => {
    setSaveName(query.trim() || ranQuery || "Untitled search");
    setSaveDialog(true);
  };
  const confirmSave = () => {
    if (filingCount === 0) return;
    const name = saveName.trim() || "Untitled search";
    fileAsCollection.mutate(
      { name, objectIds: filingIds, ...nextBoxSpot() },
      {
        onSuccess: () => {
          toast(`Filed ${filingCount} into “${name}”`);
          setSaveDialog(false);
          setListSelecting(false);
        },
      },
    );
  };

  const mode: ResultsMode = searching ? "searching" : hasSearched ? "none" : "idle";

  return (
    <div ref={rootRef} className="flex h-screen">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* ---------------------------------------------------------- header */}
        <header className="border-b px-6 pt-4 pb-3">
          <div className="flex items-center gap-2">
            <div ref={searchBoxRef} className="relative min-w-0 flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (!e.target.value) setHistoryOpen(true);
                }}
                // v0.31.1: only an empty box offers Recent searches. The box is
                // `autoFocus`, so arriving here with a query (Enter in Ctrl+K) opened the
                // list straight over the results it had just run. ArrowDown still opens it.
                onFocus={() => {
                  if (!query.trim()) setHistoryOpen(true);
                }}
                onKeyDown={onQueryKeyDown}
                placeholder="Search your Vault…"
                aria-label="Search your Vault"
                role="combobox"
                aria-expanded={historyVisible}
                aria-controls="search-history"
                aria-autocomplete="list"
                aria-activedescendant={
                  historyVisible && historyIndex >= 0 ? `search-history-${historyIndex}` : undefined
                }
                className="h-9 pr-9 pl-9 text-sm"
              />
              {query && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Clear the query"
                  onClick={() => {
                    // v0.31.1: ✕ starts over, back to "Search the Vault". It used to
                    // empty the box only, leaving "22 results for “hacker”" under it.
                    searchSeq.current++;
                    setSearching(false);
                    setQuery("");
                    setHasSearched(false);
                    setRanQuery("");
                    setResults([]);
                    setIncluded(new Set());
                    setListSelecting(false);
                    setPositions(new Map());
                    setInspectorId(null);
                    setHistoryOpen(true);
                    inputRef.current?.focus();
                  }}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X />
                </Button>
              )}

              {historyVisible && (
                <div
                  id="search-history"
                  role="listbox"
                  aria-label="Recent searches"
                  className="absolute top-[calc(100%+6px)] right-0 left-0 z-40 overflow-hidden rounded-lg border bg-popover p-1 shadow-lg animate-in fade-in-0 zoom-in-95 duration-150"
                >
                  <div className="px-2 pt-1 pb-1.5 text-sm font-medium text-muted-foreground">
                    Recent searches
                  </div>
                  {historyItems.map((q, i) => (
                    <button
                      key={q}
                      id={`search-history-${i}`}
                      role="option"
                      aria-selected={i === historyIndex}
                      onMouseEnter={() => setHistoryIndex(i)}
                      onClick={() => {
                        setQuery(q);
                        runQuery(q);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm",
                        i === historyIndex ? "bg-accent text-accent-foreground" : "text-foreground",
                      )}
                    >
                      <Clock className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{q}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Button
              // Once the results on screen are for this query, there is nothing to press.
              variant={hasSearched && query.trim() === ranQuery ? "outline" : "default"}
              onClick={() => runQuery(query)}
              disabled={searching}
              className="h-9 px-4"
            >
              {searching ? (
                <>
                  <Loader2 className="animate-spin" /> Searching…
                </>
              ) : (
                "Search"
              )}
            </Button>
          </div>

          {/* filters left, view + filing right */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <FilterBar value={filter} onChange={applyFilter} />
            <div className="ml-auto flex items-center gap-2">
              <ToggleGroup
                type="single"
                  size="sm"
                  spacing={0.5}
                  className={segmentedGroup}
                value={view}
                onValueChange={(v) => v && setView(v as "board" | "list")}
                aria-label="Result layout"
              >
                <ToggleGroupItem className={segmentedItem} value="board" aria-label="Board view">
                  <LayoutGrid /> Board
                </ToggleGroupItem>
                <ToggleGroupItem className={segmentedItem} value="list" aria-label="List view">
                  <List /> List
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>

          {/* what the result set actually is — the old header said nothing at all */}
          {hasSearched && (
            <div
              aria-live="polite"
              className="mt-3 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
            >
              <span>
                <span className="text-foreground">{results.length}</span>{" "}
                {results.length === 1 ? "result" : "results"}
                {ranQuery && (
                  <>
                    {" for "}
                    <span className="text-foreground">“{ranQuery}”</span>
                  </>
                )}
              </span>
              {view === "board" && results.length > BOARD_CAP && (
                <>
                  <span aria-hidden>·</span>
                  <span>top {BOARD_CAP} staged</span>
                </>
              )}
              {results.length > 0 && showListPicks && (
                <>
                  <span aria-hidden>·</span>
                  <span>{filingCount} selected</span>
                </>
              )}
              {results.length >= POOL_CAP && (
                <>
                  <span aria-hidden>·</span>
                  <span>capped at {POOL_CAP}</span>
                </>
              )}
              <div className="ml-auto flex items-center gap-2">
              {view === "list" && !listSelecting ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setListSelecting(true)}
                  disabled={results.length === 0}
                  title="Choose results to re-tag or file as a Collection"
                >
                  <ListChecks /> Select
                </Button>
              ) : (
                <>
                  {view === "list" && (
                    <Button variant="ghost" size="sm" onClick={() => setListSelecting(false)}>
                      Done
                    </Button>
                  )}
                  {/* v0.31.23: the same ticked set as File as Collection — untick a card
                      or a row to leave it out. Says how many can be re-tagged before it
                      runs. */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      if (await retagObjects(filingIds, { confirm: true })) setListSelecting(false);
                    }}
                    disabled={filingCount === 0}
                    title={`Re-tag these ${filingCount} ${filingCount === 1 ? "result" : "results"}`}
                  >
                    <Tags /> Re-tag these
                    {filingCount > 0 && (
                      <Badge
                        variant="secondary"
                        className="ml-0.5 h-4.5 rounded-sm px-1 text-xs tabular-nums"
                      >
                        {filingCount}
                      </Badge>
                    )}
                  </Button>
                  <Button variant="outline" size="sm" onClick={openSaveDialog} disabled={filingCount === 0}>
                    <FolderPlus /> File as Collection
                    {filingCount > 0 && (
                      <Badge
                        variant="secondary"
                        className="ml-0.5 h-4.5 rounded-sm px-1 text-xs tabular-nums"
                      >
                        {filingCount}
                      </Badge>
                    )}
                  </Button>
                </>
              )}
              </div>
            </div>
          )}

          {!vectorUsed && results.length > 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm leading-relaxed">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
              <span className="text-foreground/85">
                Keyword results only — no text embedding model is installed, so nothing here is ranked
                by meaning. Install one under Settings → Models.
              </span>
            </div>
          )}
        </header>

        {/* ---------------------------------------------------------- results */}
        {view === "board" ? (
          <div className="relative flex-1 overflow-auto">
            {board.length === 0 ? (
              <div className="flex h-full items-center justify-center p-6">
                <ResultsState
                  mode={mode}
                  query={ranQuery}
                  hasFilters={hasFilters}
                  onClearFilters={clearFilters}
                />
              </div>
            ) : (
              <div className="px-6 pt-4 pb-12">
                <p className="mb-4 text-sm text-muted-foreground">
                  Drag to arrange · Re-tag and File as Collection use the ticked cards · double-click to open
                </p>
                <div
                  className={cn(
                    "relative min-h-full transition-opacity",
                    searching && "pointer-events-none opacity-50",
                  )}
                >
                  {board.map((o, i) => {
                    const p = positions.get(o.id) ?? gridPos(i, MAX_COLS);
                    const isIncluded = included.has(o.id);
                    const isDragging = draggingId === o.id;
                    const title = titleFor(o);
                    return (
                      <div
                        key={o.id}
                        tabIndex={0}
                        aria-label={title}
                        onPointerDown={(e) => startDrag(e, o.id)}
                        onDoubleClick={() => openObject(o)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          toggleIncluded(o.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") openObject(o);
                          else if (e.key === " ") {
                            e.preventDefault();
                            toggleIncluded(o.id);
                          }
                        }}
                        style={{
                          left: p.x,
                          top: p.y,
                          width: CARD_W,
                          height: CARD_H,
                          zIndex: isDragging ? 20 : undefined,
                          // Inline, not `duration-300`: tw-animate-css drives the entrance
                          // off the same `--tw-duration` that Tailwind's `duration-*` sets
                          // for transitions, so one class cannot give the two different
                          // timings — whichever utility sorted last would win both.
                          animationDelay: `${Math.min(i, 11) * 25}ms`,
                          animationDuration: "300ms",
                        }}
                        className={cn(
                          "absolute flex flex-col overflow-hidden rounded-lg border p-3 select-none",
                          "transition-[box-shadow,border-color,opacity]",
                          "animate-in fade-in-0 slide-in-from-bottom-1 fill-mode-both",
                          isIncluded
                            ? "bg-card shadow-sm hover:shadow-md"
                            : "bg-transparent opacity-55 hover:opacity-80",
                          isDragging ? "cursor-grabbing shadow-lg" : "cursor-grab",
                        )}
                      >
                        <button
                          type="button"
                          aria-label={isIncluded ? `Drop ${title} from the selection` : `Keep ${title}`}
                          aria-pressed={isIncluded}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleIncluded(o.id);
                          }}
                          // Space/Enter on this button already fire its own click; without
                          // this the keydown also bubbles to the card, which toggles a
                          // second time (net zero) or opens the Object behind the tick.
                          onKeyDown={(e) => e.stopPropagation()}
                          className={cn(
                            "absolute top-3 right-3 flex size-4 items-center justify-center rounded-[4px] border transition-colors",
                            isIncluded
                              ? "border-input bg-accent-subtle text-accent-text"
                              : "border-input bg-background text-transparent hover:border-primary/60",
                          )}
                        >
                          <Check className="size-3" />
                        </button>

                        <span className="line-clamp-2 pr-6 text-base font-medium">{title}</span>
                        {snippetFor(o) && (
                          <p className="mt-1 mb-0 line-clamp-2 text-sm text-muted-foreground">
                            {snippetFor(o)}
                          </p>
                        )}
                        <span className="mt-auto flex items-center gap-1.5 pt-2 text-sm text-muted-foreground">
                          <TypeIcon type={o.type} size={16} />
                          {typeLabel(o)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-3.5 py-3">
            {results.length === 0 ? (
              <div className="flex h-full items-center justify-center p-6">
                <ResultsState
                  mode={mode}
                  query={ranQuery}
                  hasFilters={hasFilters}
                  onClearFilters={clearFilters}
                />
              </div>
            ) : (
              <ul className={cn("transition-opacity", searching && "pointer-events-none opacity-50")}>
                {results.map((o, i) => {
                  const title = titleFor(o);
                  const snippet = snippetFor(o);
                  return (
                    <li
                      key={o.id}
                      className="flex items-center gap-2.5 rounded-md px-2.5 py-2 hover:bg-secondary/60"
                    >
                      {listSelecting && (
                        <input
                          type="checkbox"
                          checked={included.has(o.id)}
                          onChange={() => toggleIncluded(o.id)}
                          aria-label={`Keep ${title}`}
                          className="size-3.5 shrink-0 cursor-pointer"
                        />
                      )}
                      <span className="w-7 shrink-0 text-xs tabular-nums text-muted-foreground">
                        #{i + 1}
                      </span>
                      <TypeIcon type={o.type} size={16} />
                      {/* While selecting, the row's label ticks it, as Timeline's rows do. */}
                      <button
                        type="button"
                        onClick={() => (listSelecting ? toggleIncluded(o.id) : openObject(o))}
                        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                      >
                        <span className="w-full truncate text-base font-medium">{title}</span>
                        {snippet && (
                          <span className="w-full truncate text-sm text-muted-foreground">
                            {snippet}
                          </span>
                        )}
                      </button>
                      <span className="shrink-0 text-sm text-muted-foreground">
                        {typeLabel(o)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      <AnimatedInspector
        open={inspectorId !== null}
        objectId={inspectorId}
        onClose={() => setInspectorId(null)}
        onNavigate={(peer) => setInspectorId(peer.id)}
      />

      <Dialog open={saveDialog} onOpenChange={setSaveDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>File as Collection</DialogTitle>
            <DialogDescription>
              {filingCount} {filingCount === 1 ? "Object" : "Objects"} will be filed into this new
              Collection, visible immediately on the Inbox board. Sync won't move them out, but it can
              still add new members later.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor="collection-name" className="text-sm font-medium">
              Collection name
            </label>
            <Input
              id="collection-name"
              autoFocus
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && saveName.trim() && confirmSave()}
              placeholder="Untitled search"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveDialog(false)}>
              Cancel
            </Button>
            <Button onClick={confirmSave} disabled={!saveName.trim() || fileAsCollection.isPending}>
              {fileAsCollection.isPending && <Loader2 className="animate-spin" />}
              File
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
