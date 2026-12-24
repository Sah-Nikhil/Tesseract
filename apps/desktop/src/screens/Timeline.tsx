import { useMemo, useState } from "react";
import { Tags } from "lucide-react";
import type { FilterSpec, TesseractObject } from "@tesseract/shared";
import { useTimeline } from "../lib/queries";
import { titleFor } from "../lib/objectTitle";
import FilterBar from "../components/FilterBar";
import TypeIcon from "../components/TypeIcon";
import { useRetagObjects } from "../components/RetagProgress";
import { Button } from "@/components/ui/button";
import { objectTypeLabel } from "../lib/objectTypeLabel";

const PAGE_SIZE = 60;

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function startOfWeek(d: Date): number {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - s.getDay());
  return s.getTime();
}

// D5: Today / Yesterday / This Week / month (current year) / year — computed
// client-side in the viewer's local timezone (see the plan's §5.3 note: SQLite's
// date functions are UTC-only, which gets "Today"/"Yesterday" wrong near midnight).
function bucketLabel(ts: number, now: Date): string {
  const today = startOfDay(now);
  const day = startOfDay(new Date(ts));
  const diffDays = Math.round((today - day) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (ts >= startOfWeek(now)) return "This week";
  const d = new Date(ts);
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: "long" });
  return String(d.getFullYear());
}

/** The date under a row, without repeating what its group heading says. */
function rowWhen(ts: number, bucket: string): string {
  const d = new Date(ts);
  if (bucket === "Today" || bucket === "Yesterday") {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  if (d.getFullYear() === new Date().getFullYear()) {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return fmtDate(ts);
}

function Row({
  o,
  bucket,
  onOpen,
  selecting,
  ticked,
  onTick,
}: {
  o: TesseractObject;
  onOpen: () => void;
  /** Re-tag selection mode: the row shows its checkbox, and a click ticks rather than opens. */
  selecting: boolean;
  /** v0.31.23: whether "Re-tag" includes this row. */
  ticked: boolean;
  onTick: () => void;
  /** The group heading above this row. */
  bucket: string;
}) {
  const title = titleFor(o);
  return (
    <div
      onClick={selecting ? onTick : onOpen}
      style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 8px", borderRadius: 6, cursor: "pointer", marginInline: -8 }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--accent)")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
    >
      {/* Only while choosing what to re-tag: always on, every row read as a ticked-off
          checklist. Its own click must not reach the row, which would tick it twice. */}
      {selecting && (
        <input
          type="checkbox"
          checked={ticked}
          onChange={onTick}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Re-tag ${title}`}
          className="size-3.5 shrink-0 cursor-pointer"
        />
      )}
      <span style={{ color: "var(--muted-foreground)", display: "inline-flex" }}>
        <TypeIcon type={o.type} size={15} />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "var(--text-base)", lineHeight: "var(--text-base--line-height)", fontWeight: "var(--font-weight-medium)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {title}
        </div>
        <div style={{ fontSize: "var(--text-sm)", lineHeight: "var(--text-sm--line-height)", color: "var(--muted-foreground)" }}>
          {rowWhen(o.createdAt, bucket)} · {objectTypeLabel(o.type)}
        </div>
      </div>
    </div>
  );
}

// Timeline (v0.9 D5): peer to Board/Notes/Folders — date-bucketed browsing,
// filterable by the same Tag/Collection/Type/date chips Search uses (D4/D6).
export default function Timeline({
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
}: {
  onOpenNote: (id: string) => void;
  /** v0.17: open a Custom Canvas found here (ADR-0020). */
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
}) {
  const [filter, setFilter] = useState<FilterSpec>({});
  const [pages, setPages] = useState(1);
  const timelineQ = useTimeline(filter, null, PAGE_SIZE * pages);
  // useMemo for a stable reference while loading — see Board.tsx's identical
  // comment; this feeds the `buckets` useMemo below and was re-running every
  // render otherwise.
  const items = useMemo(() => timelineQ.data ?? [], [timelineQ.data]);
  // v0.31.23: "Re-tag N results" covers the rows shown under the current filters,
  // minus the ones unticked. Kept as the unticked set, so rows that arrive with
  // "Load more" or a new filter start ticked. The checkboxes show only in selection
  // mode ("Re-tag…"), like the Tags tab's Select; entering it ticks every row again.
  const [selecting, setSelecting] = useState(false);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const retagObjects = useRetagObjects();
  const retagIds = items.filter((o) => !unticked.has(o.id)).map((o) => o.id);
  const toggle = (id: string) =>
    setUnticked((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const openObject = (o: TesseractObject) => {
    if (o.type === "custom_canvas") onOpenCanvas(o.id);
    else if (o.type === "note") onOpenNote(o.id);
    else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
    else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
  };

  const now = useMemo(() => new Date(), []);
  const buckets = useMemo(() => {
    const order: string[] = [];
    const groups = new Map<string, TesseractObject[]>();
    for (const o of items) {
      const label = bucketLabel(o.createdAt, now);
      if (!groups.has(label)) {
        groups.set(label, []);
        order.push(label);
      }
      groups.get(label)!.push(o);
    }
    return order.map((label) => ({ label, items: groups.get(label)! }));
  }, [items, now]);

  return (
    <div style={{ height: "100vh", overflowY: "auto", padding: "28px 40px" }}>
      <div style={{ maxWidth: 800, margin: "0 auto" }}>
        {/* Same size and weight as Settings' PageHeader and Insights' title — the
            three were 20px semibold, 18px regular and 18px regular. */}
        <div className="mb-4 flex items-center gap-3">
          <h1 className="m-0 flex-1 text-xl font-semibold">Timeline</h1>
          {selecting ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setSelecting(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={retagIds.length === 0}
                onClick={async () => {
                  if (await retagObjects(retagIds, { confirm: true })) setSelecting(false);
                }}
              >
                <Tags className="size-3.5" /> Re-tag {retagIds.length}{" "}
                {retagIds.length === 1 ? "result" : "results"}
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={items.length === 0}
              title="Choose which of these results to re-tag"
              onClick={() => {
                setUnticked(new Set());
                setSelecting(true);
              }}
            >
              <Tags className="size-3.5" /> Re-tag…
            </Button>
          )}
        </div>
        <FilterBar value={filter} onChange={(f) => { setFilter(f); setPages(1); }} />

        <div style={{ marginTop: 20 }}>
          {buckets.length === 0 && <p style={{ color: "var(--muted-foreground)", fontSize: "var(--text-base)" }}>Nothing here.</p>}
          {buckets.map((b) => (
            <div key={b.label} style={{ marginBottom: 22 }}>
              <div className="section-label" style={{ marginBottom: 6 }}>
                {b.label}
              </div>
              {b.items.map((o) => (
                <Row
                  key={o.id}
                  o={o}
                  bucket={b.label}
                  onOpen={() => openObject(o)}
                  selecting={selecting}
                  ticked={!unticked.has(o.id)}
                  onTick={() => toggle(o.id)}
                />
              ))}
            </div>
          ))}
        </div>

        {items.length >= PAGE_SIZE * pages && (
          <button onClick={() => setPages((p) => p + 1)} style={{ marginTop: 8 }}>
            Load more
          </button>
        )}
      </div>
    </div>
  );
}
