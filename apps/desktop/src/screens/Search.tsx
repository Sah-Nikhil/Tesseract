import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, LayoutGrid, List } from "lucide-react";
import type { FilterSpec, TesseractObject } from "@tesseract/shared";
import {
  useAddSearchHistory,
  useFileAsCollection,
  useFolderOverview,
  useRunSearch,
  useSearchHistory,
} from "../lib/queries";
import { summarize } from "../lib/tiptap";
import { AnimatedInspector } from "../components/Inspector";
import FilterBar from "../components/FilterBar";
import TypeIcon from "../components/TypeIcon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import "../ctx-menu.css"; // reuse .ctx-menu for the history dropdown

const BOARD_CAP = 50; // D9
const POOL_CAP = 300; // "complete ranked set" bound (List view), personal-vault scale

const CARD_W = 190;
const CARD_H = 130;
const GAP = 14;
const COLS = 5;

function titleFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content).title || "New note";
  if (o.type === "bookmark") return o.title || o.content || "Bookmark";
  return o.title || o.aiTitle || o.type.replace("_", " ");
}
function snippetFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content).snippet;
  return o.aiSummary ?? "";
}
function gridPos(rank: number): { x: number; y: number } {
  const col = rank % COLS;
  const row = Math.floor(rank / COLS);
  return { x: col * (CARD_W + GAP), y: row * (CARD_H + GAP) };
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
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<FilterSpec>({});
  const [results, setResults] = useState<TesseractObject[]>([]);
  const [vectorUsed, setVectorUsed] = useState(true);
  const [searching, setSearching] = useState(false);
  const [view, setView] = useState<"board" | "list">("board");
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [saveDialog, setSaveDialog] = useState(false);
  const [saveName, setSaveName] = useState("");

  const runSearch = useRunSearch();
  const addHistory = useAddSearchHistory();
  const historyQ = useSearchHistory();
  const fileAsCollection = useFileAsCollection();
  const overviewQ = useFolderOverview();

  const dragRef = useRef<{ id: string; sx: number; sy: number; startX: number; startY: number } | null>(null);

  const showToast = (msg: string) => toast(msg);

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
  const doSearch = async (q: string) => {
    const trimmed = q.trim();
    setSearching(true);
    try {
      const r = await runSearch.mutateAsync({ query: trimmed, filter, limit: POOL_CAP });
      setResults(r.results);
      setVectorUsed(r.vectorUsed);
      setIncluded(new Set(r.results.slice(0, BOARD_CAP).map((o) => o.id)));
      const posMap = new Map<string, { x: number; y: number }>();
      r.results.slice(0, BOARD_CAP).forEach((o, i) => posMap.set(o.id, gridPos(i)));
      setPositions(posMap);
      if (trimmed) void addHistory.mutateAsync(trimmed).catch(() => {});
    } catch (e) {
      // The old `onError` cleared the flag and said nothing else, so a failed search
      // was indistinguishable from an empty one. `run_search` degrades to keyword-only
      // rather than erroring when the embedder is missing, so an error reaching here
      // is a real fault and worth a toast.
      setResults([]);
      toast.error(`Search failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSearching(false);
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

  const board = results.slice(0, BOARD_CAP);
  const boardIncluded = board.filter((o) => included.has(o.id));

  const openObject = (o: TesseractObject) => {
    if (o.type === "custom_canvas") onOpenCanvas(o.id);
    else if (o.type === "note") onOpenNote(o.id);
    else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
    else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
    else setInspectorId(o.id);
  };

  const removeFromResults = (id: string) => {
    setIncluded((prev) => {
      const s = new Set(prev);
      s.delete(id);
      return s;
    });
  };
  const toggleIncluded = (id: string) =>
    setIncluded((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = positions.get(id) ?? { x: 0, y: 0 };
    dragRef.current = { id, sx: e.clientX, sy: e.clientY, startX: p.x, startY: p.y };
  };
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const x = d.startX + (e.clientX - d.sx);
      const y = d.startY + (e.clientY - d.sy);
      setPositions((prev) => new Map(prev).set(d.id, { x, y }));
    };
    const onUp = () => {
      dragRef.current = null;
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
    setSaveName(query.trim() || "Untitled search");
    setSaveDialog(true);
  };
  const confirmSave = () => {
    const spot = nextBoxSpot();
    const objectIds = view === "board" ? boardIncluded.map((o) => o.id) : [...included];
    fileAsCollection.mutate(
      { name: saveName.trim() || "Untitled search", objectIds, ...spot },
      {
        onSuccess: () => {
          showToast(`Filed ${objectIds.length} into "${saveName.trim()}"`);
          setSaveDialog(false);
        },
      },
    );
  };

  const includedCount = included.size;

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "14px 20px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", position: "relative" }}>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setHistoryOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setHistoryOpen(false);
                  void doSearch(query);
                }
              }}
              placeholder="Search…"
              style={{ flex: 1, fontSize: 14, padding: "6px 10px" }}
            />
            <button onClick={() => void doSearch(query)} disabled={searching}>
              {searching ? "Searching…" : "Search"}
            </button>
            {historyOpen && (historyQ.data?.length ?? 0) > 0 && (
              <>
                <div style={{ position: "fixed", inset: 0, zIndex: 39 }} onClick={() => setHistoryOpen(false)} />
                <div
                  className="ctx-menu"
                  style={{ position: "absolute", top: "100%", left: 0, zIndex: 40, minWidth: 260 }}
                >
                  {historyQ.data!.map((q) => (
                    <button
                      key={q}
                      onClick={() => {
                        setQuery(q);
                        setHistoryOpen(false);
                        void doSearch(q);
                      }}
                      style={{ display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <Clock size={12} style={{ flexShrink: 0, color: "var(--muted-foreground)" }} /> {q}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <FilterBar value={filter} onChange={setFilter} />
            <span style={{ flex: 1 }} />
            <button
              onClick={() => setView("board")}
              style={{
                fontSize: 12,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                ...(view === "board"
                  ? { background: "var(--accent-subtle)", borderColor: "var(--accent-border)", color: "var(--accent-text)" }
                  : {}),
              }}
            >
              <LayoutGrid size={12} /> Board
            </button>
            <button
              onClick={() => setView("list")}
              style={{
                fontSize: 12,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                ...(view === "list"
                  ? { background: "var(--accent-subtle)", borderColor: "var(--accent-border)", color: "var(--accent-text)" }
                  : {}),
              }}
            >
              <List size={12} /> List
            </button>
            <button onClick={openSaveDialog} disabled={includedCount === 0} style={{ fontSize: 12 }}>
              File as Collection ({includedCount})
            </button>
          </div>
          {!vectorUsed && results.length > 0 && (
            <div style={{ fontSize: 11, color: "var(--warn)", marginTop: 6 }}>
              Semantic ranking unavailable (embedding model not installed) — keyword results only.
            </div>
          )}
        </div>

        {view === "board" ? (
          <div
            style={{
              flex: 1,
              overflow: "auto",
              padding: 24,
              border: "2px dashed var(--border)",
              margin: 12,
              borderRadius: 12,
              background: "var(--box-fill)",
              position: "relative",
            }}
          >
            {board.length === 0 && (
              <div style={{ color: "var(--muted-foreground)", fontSize: 13 }}>
                {searching ? "Searching…" : "No results yet — type a query and press Enter."}
              </div>
            )}
            <div style={{ position: "relative", minHeight: "100%" }}>
              {board.map((o, i) => {
                const p = positions.get(o.id) ?? gridPos(i);
                const isIncluded = included.has(o.id);
                return (
                  <div
                    key={o.id}
                    onPointerDown={(e) => startDrag(e, o.id)}
                    onDoubleClick={() => openObject(o)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      removeFromResults(o.id);
                    }}
                    title="Drag to reposition · right-click to remove from results"
                    style={{
                      position: "absolute",
                      left: p.x,
                      top: p.y,
                      width: CARD_W,
                      height: CARD_H,
                      background: "var(--card)",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius)",
                      boxShadow: "var(--shadow-sm)",
                      padding: 10,
                      cursor: "grab",
                      opacity: isIncluded ? 1 : 0.35,
                      overflow: "hidden",
                    }}
                  >
                    <div style={{ fontSize: 10, color: "var(--muted-foreground)" }}>#{i + 1}</div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2, display: "flex", alignItems: "center", gap: 5 }}>
                      <TypeIcon type={o.type} size={13} /> <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{titleFor(o)}</span>
                    </div>
                    <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 4, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {snippetFor(o)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div style={{ flex: 1, overflowY: "auto", padding: "8px 20px" }}>
            {results.length === 0 && (
              <div style={{ color: "var(--muted-foreground)", fontSize: 13, padding: 16 }}>
                {searching ? "Searching…" : "No results yet — type a query and press Enter."}
              </div>
            )}
            {results.map((o, i) => (
              <div
                key={o.id}
                style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 4px", borderBottom: "1px solid var(--border)" }}
              >
                <input type="checkbox" checked={included.has(o.id)} onChange={() => toggleIncluded(o.id)} />
                <span style={{ fontSize: 11, color: "var(--muted-foreground)", width: 28 }}>#{i + 1}</span>
                <TypeIcon type={o.type} size={14} />
                <span
                  onClick={() => openObject(o)}
                  style={{ flex: 1, minWidth: 0, fontSize: 13, cursor: "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {titleFor(o)}
                </span>
                <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{o.type.replace("_", " ")}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <AnimatedInspector open={inspectorId !== null} objectId={inspectorId} onClose={() => setInspectorId(null)} onNavigate={(peer) => setInspectorId(peer.id)} />


      <Dialog open={saveDialog} onOpenChange={setSaveDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>File as Collection</DialogTitle>
            <DialogDescription>
              {includedCount} object(s) will be filed into this new Collection, visible immediately on the Inbox board. Sync won't move them out, but it can still add new members later.
            </DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveName.trim() && confirmSave()}
            style={{ width: "100%", boxSizing: "border-box" }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveDialog(false)}>
              Cancel
            </Button>
            <Button onClick={confirmSave} disabled={!saveName.trim()}>
              File
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
