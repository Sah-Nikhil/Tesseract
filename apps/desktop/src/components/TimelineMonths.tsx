import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { folderContents } from "../lib/objectTypeLabel";
import {
  dateOf,
  dayForKey,
  dotStep,
  firstDayOfWeek,
  monthGrid,
  type DayKey,
  type MonthKey,
  type Place,
  type TimelineCounts,
} from "../lib/timelineBuckets";

/** One hue, by how busy the day was (`dotStep`). The first is a day with nothing in it. */
const DOTS = ["bg-foreground/10", "bg-primary/40", "bg-primary/60", "bg-primary/80", "bg-primary"];

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

/** The weekdays' initials, in the order of the grid's columns. January 4, 2026 is a Sunday. */
const weekdayInitials = (weekStart: number) =>
  Array.from({ length: 7 }, (_, i) =>
    new Date(2026, 0, 4 + ((weekStart + i) % 7)).toLocaleDateString(undefined, { weekday: "narrow" }),
  );

/**
 * A dot per day, stronger the more was made that day. Only days with something in them are
 * buttons, and the calendar is one tab stop: arrow keys go between them.
 */
function MonthDots({
  month,
  counts,
  today,
  onJump,
}: {
  month: MonthKey;
  counts: TimelineCounts;
  today: DayKey;
  onJump: (day: DayKey) => void;
}) {
  const weekStart = useMemo(() => firstDayOfWeek(), []);
  const grid = useMemo(() => monthGrid(month, weekStart), [month, weekStart]);
  const busy = grid.filter((d): d is DayKey => d !== null && counts.days.has(d));
  const [visited, setVisited] = useState<DayKey | null>(null);
  const tabStop = visited !== null && busy.includes(visited) ? visited : busy[0];
  const gridRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={gridRef}
      role="group"
      aria-label={`Days in ${dateOf(month).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`}
      className="grid grid-cols-7 px-1.5 pt-1 pb-3"
      onKeyDown={(e) => {
        const from = (e.target as HTMLElement).dataset.dot;
        const to = from ? dayForKey(busy, from, e.key) : null;
        if (to === null) return;
        e.preventDefault(); // or the arrow scrolls the page as well
        setVisited(to);
        gridRef.current?.querySelector<HTMLElement>(`[data-dot="${to}"]`)?.focus();
      }}
    >
      {weekdayInitials(weekStart).map((d, i) => (
        <span key={i} aria-hidden className="pb-0.5 text-center text-xs text-muted-foreground">
          {d}
        </span>
      ))}
      {grid.map((day, i) => {
        if (day === null) return <span key={i} />;
        const made = counts.days.get(day);
        // Nothing has happened yet on a day to come.
        if (!made && day > today) return <span key={day} />;
        const dot = (
          <span
            className={cn(
              "size-3 rounded-full",
              DOTS[dotStep(made?.count ?? 0, counts.busiestDay)],
              day === today && "ring-1 ring-foreground/60 ring-offset-2 ring-offset-background",
            )}
          />
        );
        if (!made) {
          return (
            <span key={day} className="grid h-5.5 place-items-center">
              {dot}
            </span>
          );
        }
        const date = dateOf(day);
        const short = date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
        const long = date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
        return (
          <button
            key={day}
            type="button"
            data-dot={day}
            tabIndex={day === tabStop ? 0 : -1}
            aria-label={`${long}, ${items(made.count)}`}
            // A line may break between two kinds, never between a number and its word.
            title={`${short}\n${items(made.count)}: ${folderContents(made.types, Infinity).full}`.replace(/(\d) (?=\p{L})/gu, "$1\u00a0")}
            onClick={() => {
              setVisited(day);
              onJump(day);
            }}
            className="grid h-5.5 cursor-pointer place-items-center rounded-md hover:bg-accent"
          >
            {dot}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The months beside the Timeline, newest first: a bar per month against the busiest one, and the
 * month being read opened into its days. Choosing a month or a day takes the list there.
 */
export default function TimelineMonths({
  counts,
  today,
  current,
  onJump,
}: {
  counts: TimelineCounts;
  today: DayKey;
  /** The month at the top of the list. */
  current: MonthKey | null;
  onJump: (target: Place) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  /** The month kept open while the mouse or the keyboard is in here, however the list scrolls:
   *  the rows would otherwise move away under the pointer, and a focused day would be removed. */
  const [held, setHeld] = useState<MonthKey | null>(null);
  const has = (m: MonthKey | null) => m !== null && counts.months.some((c) => c.month === m);
  const open = has(held) ? held : has(current) ? current : counts.months[0]?.month;

  const release = () => {
    const nav = navRef.current;
    if (!nav?.matches(":hover") && !nav?.querySelector(":focus-visible")) setHeld(null);
  };

  /** Where the month just clicked was. */
  const clicked = useRef<{ month: MonthKey; top: number } | null>(null);
  const monthRow = (month: MonthKey) => navRef.current?.querySelector<HTMLElement>(`[data-row="${month}"]`);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const row = open ? monthRow(open) : null;
    if (!nav || !row) return;
    // Closing the month above moves the clicked one up; scroll back by as much, where there is
    // room to, so it stays under the mouse.
    if (clicked.current?.month === open) nav.scrollTop += row.getBoundingClientRect().top - clicked.current.top;
    clicked.current = null;
    // Then bring the whole open month into view, by scrolling this column alone.
    const box = nav.getBoundingClientRect();
    const { top, bottom } = row.getBoundingClientRect();
    if (top < box.top) nav.scrollTop -= box.top - top;
    else if (bottom > box.bottom) nav.scrollTop += Math.min(bottom - box.bottom, top - box.top);
  }, [open]);

  const thisYear = Number(today.slice(0, 4));
  return (
    <nav
      ref={navRef}
      aria-label="Months"
      onPointerEnter={() => setHeld(open ?? null)}
      onPointerLeave={release}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) setHeld(open ?? null);
      }}
      // After the focus has moved, or the element losing it still counts.
      onBlur={() => setTimeout(release, 0)}
      className="sticky top-0 max-h-[calc(100vh-3.5rem)] w-45 shrink-0 overflow-y-auto"
    >
      <ul className="m-0 list-none p-0">
        {counts.months.map(({ month, year, count }, i) => {
          const isOpen = month === open;
          const name = dateOf(month);
          return (
            <Fragment key={month}>
              {year !== (counts.months[i - 1]?.year ?? thisYear) && (
                <li className="px-1.5 pt-3 pb-1 text-sm text-muted-foreground">{year}</li>
              )}
              <li data-row={month}>
                <button
                  type="button"
                  aria-current={month === current ? "true" : undefined}
                  aria-expanded={isOpen}
                  aria-label={`${name.toLocaleDateString(undefined, { month: "long", year: "numeric" })}, ${items(count)}`}
                  onClick={() => {
                    const row = monthRow(month);
                    if (row) clicked.current = { month, top: row.getBoundingClientRect().top };
                    setHeld(month);
                    onJump(month);
                  }}
                  className={cn(
                    "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-sm",
                    month === current ? "bg-accent-subtle text-foreground" : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  <span className="w-8 shrink-0">{name.toLocaleDateString(undefined, { month: "short" })}</span>
                  <span className="min-w-0 flex-1">
                    <span
                      className="block h-1.5 min-w-1 rounded-full bg-primary/65"
                      style={{ width: `${(count / counts.busiestMonth) * 100}%` }}
                    />
                  </span>
                  <span className="min-w-6 text-right tabular-nums">{count.toLocaleString()}</span>
                </button>
                {isOpen && <MonthDots month={month} counts={counts} today={today} onJump={onJump} />}
              </li>
            </Fragment>
          );
        })}
      </ul>
    </nav>
  );
}
