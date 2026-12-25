import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ArrowUp, Tags } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { FilterSpec, TesseractObject } from "@tesseract/shared";
import { useFolderOverview, useTimeline, useTimelineEntries } from "../lib/queries";
import { titleFor } from "../lib/objectTitle";
import { hostOf } from "../components/BookmarkCard";
import FilterBar from "../components/FilterBar";
import TimelineCalendar, { type CalendarPlace } from "../components/TimelineCalendar";
import TypeIcon from "../components/TypeIcon";
import { useRetagObjects } from "../components/RetagProgress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { objectTypeLabel } from "../lib/objectTypeLabel";
import { BOUNCE_PX, forThePage, glide, lessMotion, SCROLL_KEYS, slideIn } from "../lib/glide";
import { previewFor } from "../lib/timelineRow";
import {
  countEntries,
  dateOf,
  dayKey,
  dayLabel,
  groupRows,
  listFor,
  monthOf,
  PAGE_SIZE,
  placeEnd,
  type DayKey,
  type MonthKey,
  type Place,
  type TimelineList,
} from "../lib/timelineBuckets";
import { useNarrow } from "../lib/useNarrow";
import { opensOutside, useOpenOutside } from "../lib/useOpenOutside";

/** The width of the screen without the rail, below which the calendar would leave the rows
 *  under about 520px: it steps aside, as every side list does in a small window. */
const CALENDAR_MIN = 800;

/** The types with a screen of their own. */
const SCREENS = new Set<string>(["custom_canvas", "note", "canvas_drawing", "voice_memo"]);
/** Whether a click opens it. A task, a contact or an idea opens nowhere in the app. */
const opens = (type: string) => SCREENS.has(type) || opensOutside(type);

/** Under a row: its day is the heading above it. Kept, because making a formatter is slow. */
const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** What the Timeline shows, kept on its navigation-stack entry so that Back returns to it. */
export interface TimelineView {
  filter: FilterSpec;
  list: TimelineList;
  month: MonthKey | null;
  top: number;
  /** The row at the top and how far down it was: new rows above it must not move it. */
  row: { id: string; offset: number } | null;
  calendar: CalendarPlace;
  opened: { day: DayKey } | null;
}

/** Something the page does once its rows are there. */
type Pending =
  | { kind: "glide"; to: Place }
  /** In a list that replaces this one; `null` is its top. */
  | { kind: "arrive"; to: Place | null; from: "above" | "below" }
  | { kind: "top" }
  | { kind: "restore"; view: TimelineView };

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

/** Kept as it was until something about it changes: there can be a thousand of them. */
const Row = memo(function Row({
  o,
  folder,
  onOpen,
  selecting,
  ticked,
  onTick,
}: {
  o: TesseractObject;
  /** The name of the folder it is filed in. */
  folder: string | undefined;
  /** Absent for a type that has nothing to open. */
  onOpen: ((o: TesseractObject) => void) | undefined;
  /** Re-tag selection mode: the row shows its checkbox, and a click ticks rather than opens. */
  selecting: boolean;
  /** v0.31.23: whether "Re-tag" includes this row. */
  ticked: boolean;
  onTick: (id: string) => void;
}) {
  const title = titleFor(o);
  const preview = useMemo(() => previewFor(o), [o]);
  const isLink = o.type === "bookmark" || o.type === "website";
  const picture = o.thumbnailPath ?? o.extBookmark?.picturePath;
  const meta = [
    timeOfDay.format(o.createdAt),
    objectTypeLabel(o.type),
    o.type === "voice_memo" ? formatDuration(o.durationMs) : null,
    // An untitled link is called by its address, which already says the site.
    isLink && title !== o.content ? hostOf(o.content) : null,
  ].filter(Boolean);
  const tick = () => onTick(o.id);
  const onClick = selecting ? tick : onOpen && (() => onOpen(o));
  return (
    <div
      data-day={dayKey(o.createdAt)}
      data-object={o.id}
      onClick={onClick}
      className={cn("-mx-2.5 flex items-start gap-3 rounded-md px-2.5 py-2", onClick && "cursor-pointer hover:bg-accent")}
    >
      {/* Only while choosing what to re-tag: always on, every row read as a ticked-off
          checklist. Its own click must not reach the row, which would tick it twice. */}
      {selecting && (
        <input
          type="checkbox"
          checked={ticked}
          onChange={tick}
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
                onOpen(o);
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
});

// Timeline (v0.9 D5): peer to Board/Notes/Folders — date-bucketed browsing,
// filterable by the same Tag/Collection/Type/date chips Search uses (D4/D6).
//
// v0.40.4: the headings and the calendar on the right count everything under the filter
// (`timeline_entries`), while the rows load a page at a time. Choosing a month or a day loads the
// rows on the way and scrolls through them; one with too many on the way starts the list there
// (`listFor`).
export default function Timeline({
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
  view,
}: {
  onOpenNote: (id: string) => void;
  /** v0.17: open a Custom Canvas found here (ADR-0020). */
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
  /** Where to start, if anywhere, and where to leave word for Back. */
  view: { current: TimelineView | null };
}) {
  const [start] = useState(view.current);
  const [filter, setFilter] = useState<FilterSpec>(start?.filter ?? {});
  const [list, setList] = useState<TimelineList>(start?.list ?? { start: null, pages: 1 });
  const before = list.start === null ? null : placeEnd(list.start);
  const limit = PAGE_SIZE * list.pages;
  const timelineQ = useTimeline(filter, before, limit);
  const settled = !timelineQ.isPlaceholderData && timelineQ.data !== undefined;
  /** Where the rows on screen start: the last list's stay up until the next one's arrive. */
  const [shownStart, setShownStart] = useState(list.start);
  if ((settled || timelineQ.isError) && shownStart !== list.start) setShownStart(list.start);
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
  const toggle = useCallback(
    (id: string) =>
      setUnticked((prev) => {
        const s = new Set(prev);
        if (s.has(id)) s.delete(id);
        else s.add(id);
        return s;
      }),
    [],
  );

  const { openOutside, lightbox } = useOpenOutside();
  /** The day last opened, ringed in the calendar. A new object each time, so opening the same day
   *  again finds it again. */
  const [opened, setOpened] = useState(start?.opened ?? null);
  /** For the rows, which must not be drawn again because one of these is a new function. */
  const open = useRef<(o: TesseractObject) => void>(undefined);
  const openRow = useCallback((o: TesseractObject) => open.current?.(o), []);

  // The day, not the moment: the app stays open for days, and "Today" has to move on.
  const today = dayKey(Date.now());
  const groups = useMemo(() => groupRows(items), [items]);
  const counts = useMemo(() => countEntries(entries), [entries]);

  // --- Where the page is, and going somewhere else ---

  const pageRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(pageRef, CALENDAR_MIN);
  const [scrolledTo, setScrolledTo] = useState<MonthKey | null>(start?.month ?? null);
  const currentMonth = scrolledTo ?? (groups[0] ? monthOf(groups[0].day) : null);
  const calendarPlace = useRef<CalendarPlace>(start?.calendar ?? { top: 0, month: null, opened: null });
  const pending = useRef<Pending | null>(start && { kind: "restore", view: start });
  /** Ends the glide or the slide that is under way. Until then nothing on the page is where it will be. */
  const gliding = useRef<(() => void) | null>(null);

  /** The top of what can be read: under the bar that says where the list starts. */
  const readingLine = () => pageRef.current!.getBoundingClientRect().top + (bannerRef.current?.offsetHeight ?? 0);

  /** The day whose heading is at the top. */
  const readDay = useCallback((): DayKey | null => {
    // Rounding can leave a heading a fraction of a pixel short of the line.
    const line = readingLine() + 2;
    let day: DayKey | null = null;
    for (const el of pageRef.current!.querySelectorAll<HTMLElement>("[data-section]")) {
      if (day !== null && el.getBoundingClientRect().top > line) break;
      day = el.dataset.section ?? null;
    }
    return day;
  }, []);

  /** Empty room under the last rows, so that the days near the end can reach the top as well. */
  const makeRoom = useCallback((top: number, atLeast = 0) => {
    const [page, tail] = [pageRef.current!, tailRef.current!];
    const above = tail.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
    const under = parseFloat(getComputedStyle(page).paddingBottom);
    tail.style.height = `${Math.ceil(Math.max(0, atLeast, top + page.clientHeight - under - above))}px`;
  }, []);

  /** The scroll position that brings a day's heading, or a month's first, exactly to the top. */
  const placeOf = useCallback((target: Place): number | null => {
    const page = pageRef.current!;
    const el = page.querySelector(target === monthOf(target) ? `[data-month="${target}"]` : `[data-section="${target}"]`);
    if (!el) return null;
    // What is above the newest day belongs with it: the title and the filters.
    if (!bannerRef.current && el === page.querySelector("[data-section]")) return 0;
    return page.scrollTop + el.getBoundingClientRect().top - readingLine();
  }, []);

  const arrived = useCallback(() => {
    gliding.current = null;
    makeRoom(pageRef.current!.scrollTop);
    const day = readDay();
    if (day) setScrolledTo(monthOf(day));
  }, [makeRoom, readDay]);

  /** The heading that stands at the top because its rows go under it, not because it is there by itself. */
  const stuckHeading = useCallback((): HTMLElement | null => {
    const day = readDay();
    const el = day === null ? null : pageRef.current!.querySelector<HTMLElement>(`[data-section="${day}"]`);
    return el && el.getBoundingClientRect().top < readingLine() - 1 ? el.querySelector("h2") : null;
  }, [readDay]);

  /**
   * For the length of a glide the headings travel with their rows. Each one stopping at the top for an
   * instant, on top of the one before, was a flicker of dates. The day being left fades out; the one
   * arrived at is at the top already, so it only has to stay there. Returns what ends it.
   */
  const letHeadingsTravel = useCallback(
    (target: Place) => {
      const page = pageRef.current!;
      const left = stuckHeading();
      const same = left?.closest<HTMLElement>("[data-section]")?.dataset.section === target;
      const fade = same ? undefined : left?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
      left?.setAttribute("data-stuck", "");
      page.dataset.gliding = "";
      return () => {
        delete page.dataset.gliding;
        left?.removeAttribute("data-stuck");
        fade?.cancel();
        // Stopped on the way: a heading that was not there has to appear.
        if (!lessMotion()) stuckHeading()?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
      };
    },
    [stuckHeading],
  );

  const glideTo = useCallback(
    (target: Place) => {
      const page = pageRef.current!;
      const settle = letHeadingsTravel(target);
      const place = () => {
        const to = placeOf(target) ?? page.scrollTop;
        makeRoom(to + BOUNCE_PX, tailRef.current!.offsetHeight);
        return to;
      };
      let ended = false;
      const stop = glide(page, place, () => {
        ended = true;
        settle();
        arrived();
      });
      if (!ended) gliding.current = stop;
    },
    [arrived, letHeadingsTravel, makeRoom, placeOf],
  );

  useLayoutEffect(() => {
    const next = pending.current;
    if (!settled || next === null) return;
    pending.current = null;
    if (next.kind === "glide") return glideTo(next.to);
    const page = pageRef.current!;
    let top = 0;
    if (next.kind === "arrive" && next.to !== null) top = placeOf(next.to) ?? 0;
    if (next.kind === "restore") {
      const { row } = next.view;
      const el = row && page.querySelector(`[data-object="${CSS.escape(row.id)}"]`);
      top = el ? page.scrollTop + el.getBoundingClientRect().top - page.getBoundingClientRect().top - row.offset : next.view.top;
    }
    makeRoom(top);
    page.scrollTop = top;
    if (next.kind === "arrive" && !lessMotion()) gliding.current = slideIn(rowsRef.current!, next.from, arrived);
  }, [settled, groups, arrived, glideTo, makeRoom, placeOf]);

  const jumpTo = (target: Place) => {
    gliding.current?.();
    const page = pageRef.current!;
    const reading = readDay();
    moveTo(monthOf(target));
    const next = listFor(entries, list, target);
    if (settled) {
      // Loaded, with a screenful of rows under it or nothing more to load: scrolling is enough.
      const at = placeOf(target);
      const below = at === null ? 0 : page.scrollHeight - tailRef.current!.offsetHeight - at;
      const enough = at !== null && (below >= page.clientHeight || items.length < limit);
      if (enough || (next.start === list.start && next.pages === list.pages)) {
        glideTo(target);
        return;
      }
    }
    const from = reading !== null && placeEnd(target) > placeEnd(reading) ? "above" : "below";
    pending.current = next.start === list.start ? { kind: "glide", to: target } : { kind: "arrive", to: target, from };
    setList(next);
  };
  const listNewest = (then: Pending) => {
    gliding.current?.();
    pending.current = then;
    moveTo(null);
    setList({ start: null, pages: 1 });
  };
  /** The list reads another month now, and leaves the day that was opened behind. */
  const moveTo = (month: MonthKey | null) => {
    if (month !== currentMonth && opened && month !== monthOf(opened.day)) setOpened(null);
    setScrolledTo(month);
  };

  const onScroll = () => {
    // On the way somewhere else: what goes past is not what is being read.
    if (pending.current !== null || gliding.current !== null) return;
    // The room a jump left under the last row goes as soon as it is out of sight.
    if (tailRef.current!.offsetHeight > 0) makeRoom(pageRef.current!.scrollTop);
    const day = readDay();
    if (day) moveTo(monthOf(day));
  };
  /** Scrolled by hand before a jump's rows were here: it stays where the user is. */
  const byHand = (e: React.SyntheticEvent) => {
    if (pending.current?.kind === "glide" && forThePage(e.nativeEvent)) pending.current = null;
  };

  // --- Opening a row, and coming back from it ---

  const leaving = useRef({ filter, list, month: scrolledTo, opened });
  useLayoutEffect(() => {
    // While another list loads, the rows on screen are still the last one's.
    const shown = settled || filter !== leaving.current.filter ? list : leaving.current.list;
    leaving.current = { filter, list: shown, month: scrolledTo, opened };
    open.current = (o) => {
      const now = { day: dayKey(o.createdAt) };
      setOpened(now);
      // What opens on a screen of its own takes this one away before it is drawn again.
      leaving.current.opened = now;
      if (o.type === "custom_canvas") onOpenCanvas(o.id);
      else if (o.type === "note") onOpenNote(o.id);
      else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
      else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
      else openOutside(o);
    };
  });
  useLayoutEffect(
    () => () => {
      const page = pageRef.current;
      // Left again before its rows were back.
      if (!page || pending.current?.kind === "restore") return;
      gliding.current?.();
      const line = page.getBoundingClientRect().top;
      const first = [...page.querySelectorAll<HTMLElement>("[data-object]")].find((el) => el.getBoundingClientRect().bottom > line);
      view.current = {
        ...leaving.current,
        top: page.scrollTop,
        // At the very top, new rows are welcome.
        row: first && page.scrollTop > 0 ? { id: first.dataset.object!, offset: first.getBoundingClientRect().top - line } : null,
        calendar: calendarPlace.current,
      };
    },
    [view],
  );

  const showCalendar = !narrow && counts.months.length > 0;

  return (
    <div
      ref={pageRef}
      onScroll={onScroll}
      onWheelCapture={byHand}
      onTouchStartCapture={byHand}
      onKeyDownCapture={(e) => SCROLL_KEYS.has(e.key) && byHand(e)}
      // The day's heading stays at the top, so a row reached with Tab has to stop below it.
      className={cn("group/page h-screen overflow-y-auto px-6 pt-7 pb-12", shownStart === null ? "scroll-pt-10" : "scroll-pt-22")}
    >
      {/* The calendar is at the window's edge, and the rows are in the middle of what is left. */}
      <div className="flex items-start gap-8">
        <div className={cn("mx-auto min-w-0 flex-1", narrow ? "max-w-200" : "max-w-240")}>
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
              listNewest({ kind: "top" });
            }}
          />

          <div className="mt-6">
            {shownStart !== null && (
              <div
                ref={bannerRef}
                role="status"
                // Above the page's own top padding, or rows show through over it.
                className="sticky -top-7 z-20 -mx-2.5 flex h-12 items-center gap-3 bg-background px-2.5 text-sm text-muted-foreground"
              >
                <span className="flex-1">
                  {dateOf(shownStart).toLocaleDateString(undefined, {
                    month: "long",
                    day: shownStart === monthOf(shownStart) ? undefined : "numeric",
                    year: "numeric",
                  })}{" "}
                  and earlier
                </span>
                <Button variant="outline" size="sm" onClick={() => listNewest({ kind: "arrive", to: null, from: "above" })}>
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
            <div ref={rowsRef}>
              {groups.map(({ day, rows }) => {
                const count = counts.days.get(day)?.count;
                return (
                  <section key={day} data-section={day} data-month={monthOf(day)} className="mb-4">
                    {/* The day being read stays at the top, and its rows go under it. */}
                    <h2
                      className={cn(
                        "section-label sticky z-10 -mx-2.5 group-data-gliding/page:not-data-stuck:static my-0 flex items-baseline gap-2 bg-background px-2.5 py-2",
                        shownStart === null ? "-top-7" : "top-5",
                      )}
                    >
                      {dayLabel(day, today)}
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
                        folder={o.primaryCollectionId ? folderNames.get(o.primaryCollectionId) : undefined}
                        onOpen={opens(o.type) ? openRow : undefined}
                        selecting={selecting}
                        ticked={!unticked.has(o.id)}
                        onTick={toggle}
                      />
                    ))}
                  </section>
                );
              })}
            </div>

            {items.length >= limit && (
              <Button variant="outline" size="sm" onClick={() => setList((l) => ({ ...l, pages: l.pages + 1 }))}>
                Load more
              </Button>
            )}
            <div ref={tailRef} />
          </div>
        </div>

        {showCalendar && (
          <TimelineCalendar
            counts={counts}
            today={today}
            current={currentMonth}
            opened={opened}
            place={calendarPlace}
            onJump={jumpTo}
          />
        )}
        {!narrow && entriesQ.isError && counts.total === 0 && (
          <p className="m-0 w-40 shrink-0 text-sm text-muted-foreground">Couldn't load the calendar.</p>
        )}
      </div>
      {lightbox}
    </div>
  );
}
