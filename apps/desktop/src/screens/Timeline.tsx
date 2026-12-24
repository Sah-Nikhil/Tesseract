import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ArrowUp, Tags } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { FilterSpec, TesseractObject } from "@tesseract/shared";
import { useFolderOverview, useTimeline, useTimelineEntries } from "../lib/queries";
import { titleFor } from "../lib/objectTitle";
import { hostOf } from "../components/BookmarkCard";
import FilterBar from "../components/FilterBar";
import TimelineCalendar from "../components/TimelineCalendar";
import TypeIcon from "../components/TypeIcon";
import { useRetagObjects } from "../components/RetagProgress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { objectTypeLabel } from "../lib/objectTypeLabel";
import { previewFor } from "../lib/timelineRow";
import {
  countEntries,
  dateOf,
  dayKey,
  groupRows,
  headingCounts,
  monthEnd,
  monthOf,
  rowsAbove,
  type Bucket,
  type MonthKey,
  type Place,
} from "../lib/timelineBuckets";
import { useNarrow } from "../lib/useNarrow";
import { opensOutside, useOpenOutside } from "../lib/useOpenOutside";

const PAGE_SIZE = 60;

/** The width of the screen without the rail, below which the calendar would leave the rows
 *  under about 520px: it steps aside, as every side list does in a small window. */
const CALENDAR_MIN = 800;

/** Space left above a row or heading that a jump brings to the top, in px. */
const JUMP_GAP = 16;

/** The types with a screen of their own. */
const SCREENS = new Set<string>(["custom_canvas", "note", "canvas_drawing", "voice_memo"]);
/** Whether a click opens it. A task, a contact or an idea opens nowhere in the app. */
const opens = (type: string) => SCREENS.has(type) || opensOutside(type);

/** The date under a row, without repeating what its group heading says. */
function rowWhen(ts: number, bucket: Bucket): string {
  const d = new Date(ts);
  return bucket.kind === "day"
    ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Where a day or a month starts among the loaded rows. */
function placeOf(page: HTMLElement, target: Place): HTMLElement | null {
  if (target === monthOf(target)) return page.querySelector(`[data-month="${target}"]`);
  const row = page.querySelector<HTMLElement>(`[data-day="${target}"]`);
  // The first row under a heading brings the heading with it.
  return row?.previousElementSibling?.matches("[data-day]") ? row : (row?.closest<HTMLElement>("[data-month]") ?? null);
}

/** The picture at the end of a row. One that can't be loaded takes no room. */
function Thumb({ path }: { path: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <img
      src={convertFileSrc(path)}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setBroken(true)}
      className="h-11.5 w-16 shrink-0 rounded-md object-cover"
    />
  );
}

function Row({
  o,
  bucket,
  folder,
  onOpen,
  selecting,
  ticked,
  onTick,
}: {
  o: TesseractObject;
  /** The group heading above this row. */
  bucket: Bucket;
  /** The name of the folder it is filed in. */
  folder: string | undefined;
  /** Absent for a type that has nothing to open. */
  onOpen: (() => void) | undefined;
  /** Re-tag selection mode: the row shows its checkbox, and a click ticks rather than opens. */
  selecting: boolean;
  /** v0.31.23: whether "Re-tag" includes this row. */
  ticked: boolean;
  onTick: () => void;
}) {
  const title = titleFor(o);
  const preview = useMemo(() => previewFor(o), [o]);
  const isLink = o.type === "bookmark" || o.type === "website";
  const picture = o.thumbnailPath ?? o.extBookmark?.picturePath;
  const meta = [
    rowWhen(o.createdAt, bucket),
    objectTypeLabel(o.type),
    o.type === "voice_memo" ? formatDuration(o.durationMs) : null,
    // An untitled link is called by its address, which already says the site.
    isLink && title !== o.content ? hostOf(o.content) : null,
  ].filter(Boolean);
  const onClick = selecting ? onTick : onOpen;
  return (
    <div
      data-day={dayKey(o.createdAt)}
      onClick={onClick}
      className={cn("-mx-2.5 flex items-start gap-3 rounded-md px-2.5 py-2", onClick && "cursor-pointer hover:bg-accent")}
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
          className="mt-2 size-3.5 shrink-0 cursor-pointer"
        />
      )}
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md border bg-muted">
        <TypeIcon type={o.type} size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-medium">
          {onOpen && !selecting ? (
            // The row takes the mouse; this is the same action for the keyboard.
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="max-w-full cursor-pointer truncate rounded-sm text-left align-top"
            >
              {title}
            </button>
          ) : (
            title
          )}
        </div>
        {preview && <div className="mt-0.5 truncate text-sm text-muted-foreground">{preview}</div>}
        <div className="mt-0.5 flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          <span className="truncate">{meta.join(" · ")}</span>
          {folder && (
            <Badge variant="secondary" className="min-w-0 shrink py-0 font-normal">
              <span className="truncate">{folder}</span>
            </Badge>
          )}
        </div>
      </div>
      {picture && <Thumb key={picture} path={picture} />}
    </div>
  );
}

// Timeline (v0.9 D5): peer to Board/Notes/Folders — date-bucketed browsing,
// filterable by the same Tag/Collection/Type/date chips Search uses (D4/D6).
//
// v0.40.4: the headings and the calendar on the right count everything under the filter
// (`timeline_entries`), while the rows load a page at a time. Choosing a month or a day that
// isn't loaded starts the list at the end of that month instead of loading all that is newer.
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
  /** Which rows are listed: `pages` of them, from the newest or from the end of `month`. */
  const [list, setList] = useState<{ month: MonthKey | null; pages: number }>({ month: null, pages: 1 });
  const before = list.month === null ? null : monthEnd(list.month);
  const limit = PAGE_SIZE * list.pages;
  const timelineQ = useTimeline(filter, before, limit);
  const entriesQ = useTimelineEntries(filter);
  const foldersQ = useFolderOverview();
  // useMemo for a stable reference while loading — see Board.tsx's identical
  // comment; this feeds the `groups` useMemo below and was re-running every
  // render otherwise.
  const items = useMemo(() => timelineQ.data ?? [], [timelineQ.data]);
  const entries = useMemo(() => entriesQ.data ?? [], [entriesQ.data]);
  const folderNames = useMemo(
    () => new Map(foldersQ.data?.collections.map((c) => [c.id, c.name])),
    [foldersQ.data],
  );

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

  const { openOutside, lightbox } = useOpenOutside();
  const openObject = (o: TesseractObject) => {
    if (o.type === "custom_canvas") onOpenCanvas(o.id);
    else if (o.type === "note") onOpenNote(o.id);
    else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
    else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
    else openOutside(o);
  };

  // The day, not the moment: the app stays open for days, and "Today" has to move on.
  const today = dayKey(Date.now());
  const groups = useMemo(() => groupRows(items, dateOf(today)), [items, today]);
  const counts = useMemo(() => countEntries(entries), [entries]);
  const headings = useMemo(() => headingCounts(counts, dateOf(today)), [counts, today]);

  // --- Where the page is, and going somewhere else ---

  const pageRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(pageRef, CALENDAR_MIN);
  const [scrolledTo, setScrolledTo] = useState<MonthKey | null>(null);
  const currentMonth = scrolledTo ?? groups[0]?.bucket.month ?? null;
  /** A jump waiting for its rows; `to: null` is the top of the list. */
  const pending = useRef<{ to: Place | null } | null>(null);
  /** Where the last jump left the page. The month near the end of a list can't always reach the
   *  top, and its own scroll event would then mark a different one. */
  const landedAt = useRef<number | null>(null);

  const land = useCallback((target: Place | null) => {
    const page = pageRef.current;
    if (!page) return;
    const el = target === null ? null : placeOf(page, target);
    // The first group's heading belongs with what is above it: the title and the filters.
    const first = el !== null && el === page.querySelector("[data-month]");
    page.scrollTop =
      !el || first
        ? 0
        : page.scrollTop +
          el.getBoundingClientRect().top -
          page.getBoundingClientRect().top -
          (bannerRef.current?.offsetHeight ?? 0) -
          JUMP_GAP;
    landedAt.current = page.scrollTop;
  }, []);

  const settled = !timelineQ.isPlaceholderData && timelineQ.data !== undefined;
  useLayoutEffect(() => {
    if (!settled || pending.current === null) return;
    land(pending.current.to);
    pending.current = null;
  }, [settled, groups, land]);

  const jumpTo = (target: Place) => {
    const page = pageRef.current;
    if (!page) return;
    const month = monthOf(target);
    setScrolledTo(month);
    const start = month === counts.months[0] ? null : month;
    const need = rowsAbove(entries, start === null ? null : monthEnd(start), target) + PAGE_SIZE;
    const next = { month: start, pages: Math.ceil(need / PAGE_SIZE) };
    const el = placeOf(page, target);
    if (settled) {
      // Loaded, with a screenful of rows under it or nothing more to load: scrolling is enough.
      const below = el ? page.scrollHeight - page.scrollTop - el.getBoundingClientRect().top : 0;
      const enough = el !== null && (below >= page.clientHeight || items.length < limit);
      if (enough || (next.month === list.month && next.pages === list.pages)) {
        land(target);
        return;
      }
    }
    pending.current = { to: target };
    setList(next);
  };
  const backToNewest = () => {
    pending.current = { to: null };
    setScrolledTo(null);
    setList({ month: null, pages: 1 });
  };

  const onScroll = () => {
    const page = pageRef.current;
    // On the way somewhere else: the rows here are still the old ones.
    if (!page || pending.current !== null) return;
    if (landedAt.current !== null && Math.abs(page.scrollTop - landedAt.current) < 1) return;
    landedAt.current = null;
    // The month being read is the last one whose heading has passed the top of the page.
    const line = page.getBoundingClientRect().top + (bannerRef.current?.offsetHeight ?? 0) + 3 * JUMP_GAP;
    let month: MonthKey | null = null;
    for (const el of page.querySelectorAll<HTMLElement>("[data-month]")) {
      if (month !== null && el.getBoundingClientRect().top > line) break;
      month = el.dataset.month ?? null;
    }
    setScrolledTo(month);
  };

  const showCalendar = !narrow && counts.months.length > 0;

  return (
    <div ref={pageRef} onScroll={onScroll} className="h-screen overflow-y-auto px-6 pt-7 pb-12">
      <div className={cn("mx-auto", narrow ? "max-w-200" : "max-w-250")}>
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
                // The rows of the last filter stay up until the new ones arrive.
                disabled={retagIds.length === 0 || !settled}
                onClick={async () => {
                  if (await retagObjects(retagIds, { confirm: true })) setSelecting(false);
                }}
              >
                <Tags /> Re-tag {retagIds.length}{" "}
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
              <Tags /> Re-tag…
            </Button>
          )}
        </div>
        <FilterBar
          value={filter}
          onChange={(f) => {
            setFilter(f);
            backToNewest();
          }}
        />

        <div className="mt-6 flex items-start gap-8">
          <div className="min-w-0 flex-1">
            {list.month !== null && (
              <div
                ref={bannerRef}
                role="status"
                // Above the page's own top padding, or rows show through over it.
                className="sticky -top-7 z-10 mb-2 flex items-center gap-3 bg-background py-2 text-sm text-muted-foreground"
              >
                <span className="flex-1">
                  {dateOf(list.month).toLocaleDateString(undefined, { month: "long", year: "numeric" })} and earlier
                </span>
                <Button variant="outline" size="sm" onClick={backToNewest}>
                  <ArrowUp /> Back to newest
                </Button>
              </div>
            )}

            {timelineQ.isError ? (
              <div className="flex items-center gap-3 text-base text-muted-foreground">
                Couldn't load the Timeline.
                <Button variant="outline" size="sm" onClick={() => void timelineQ.refetch()}>
                  Try again
                </Button>
              </div>
            ) : timelineQ.isPending ? (
              <p className="m-0 text-base text-muted-foreground">Loading…</p>
            ) : (
              groups.length === 0 && <p className="m-0 text-base text-muted-foreground">Nothing here.</p>
            )}
            {groups.map(({ bucket, rows }) => {
              const count = headings.get(bucket.key);
              return (
                <section key={bucket.key} data-month={bucket.month} className="mb-6">
                  <h2 className="section-label m-0 mb-2 flex items-baseline gap-2">
                    {bucket.label}
                    {count !== undefined && (
                      <span className="font-normal text-muted-foreground tabular-nums">
                        {count.toLocaleString()} {count === 1 ? "item" : "items"}
                      </span>
                    )}
                  </h2>
                  {rows.map((o) => (
                    <Row
                      key={o.id}
                      o={o}
                      bucket={bucket}
                      folder={o.primaryCollectionId ? folderNames.get(o.primaryCollectionId) : undefined}
                      onOpen={opens(o.type) ? () => openObject(o) : undefined}
                      selecting={selecting}
                      ticked={!unticked.has(o.id)}
                      onTick={() => toggle(o.id)}
                    />
                  ))}
                </section>
              );
            })}

            {items.length >= limit && (
              <Button variant="outline" size="sm" onClick={() => setList((l) => ({ ...l, pages: l.pages + 1 }))}>
                Load more
              </Button>
            )}
          </div>

          {showCalendar && (
            <TimelineCalendar counts={counts} today={today} current={currentMonth} onJump={jumpTo} />
          )}
          {!narrow && entriesQ.isError && counts.total === 0 && (
            <p className="m-0 w-48 shrink-0 text-sm text-muted-foreground">Couldn't load the calendar.</p>
          )}
        </div>
      </div>
      {lightbox}
    </div>
  );
}
