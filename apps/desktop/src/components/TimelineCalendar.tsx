import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { lessMotion } from "../lib/glide";
import {
  calendarMonths,
  dateOf,
  dayForKey,
  dotStep,
  firstDayOfWeek,
  monthOf,
  YEAR_GAP,
  type CalendarMonth,
  type DayKey,
  type MonthKey,
  type Place,
  type TimelineCounts,
} from "../lib/timelineBuckets";
import DayCard from "./DayCard";

/** From one dot to the next, across and down, and a dot's radius, in px. */
const PITCH = 15.5;
const RADIUS = 5.5;

/** One hue, by how busy the day was (`dotStep`). The first is a day with nothing in it. */
const DOTS = ["fill-foreground/10", "fill-primary/32", "fill-primary/55", "fill-primary/78", "fill-primary"];

const center = (n: number) => (n + 0.5) * PITCH;
const circle = (col: number, row: number) =>
  `M${center(col) - RADIUS} ${center(row)}a${RADIUS} ${RADIUS} 0 1 0 ${2 * RADIUS} 0a${RADIUS} ${RADIUS} 0 1 0 ${-2 * RADIUS} 0`;

const flatLine = (row: number) => `M0 ${row * PITCH}H${7 * PITCH}`;

/** The line above a month: under the newer month's days, with a step where they share a week. */
function lineAbove({ days: [{ row, col }], newYear }: CalendarMonth): string {
  if (col === 6 || newYear) return flatLine(row);
  const [top, right] = [row * PITCH, 7 * PITCH];
  const step = (col + 1) * PITCH;
  return `M0 ${top}H${step - 4}q4 0 4 4V${top + PITCH - 4}q0 4 4 4H${right}`;
}

/** And the one below it: the older month's, except where the year changes and there is a gap between. */
const lineBelow = (month: CalendarMonth, older: CalendarMonth) =>
  older.newYear ? flatLine(month.bottom + 1) : lineAbove(older);

// While a month's name is pointed at or has the keyboard: that month gets its lines, and the others
// fade. All of it is CSS, so no dot is drawn again.
const FADE = "transition-opacity duration-150 motion-reduce:transition-none";
const OTHER_MONTH =
  "group-has-[[data-name]:is(:hover,:focus-visible)]/calendar:not-has-[[data-name]:is(:hover,:focus-visible)]:opacity-25";
const LINES = "opacity-0 group-has-[[data-name]:is(:hover,:focus-visible)]/month:opacity-100";

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

/** An item dated before this has lost its date (1970 is a clock at zero). It keeps its row, but one of
 *  them would stretch the calendar over decades of empty days. */
const FIRST_DAY: DayKey = "2000-01-01";

// Kept: making a formatter is slow, and years of days need hundreds of names.
const dayName = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const monthName = {
  short: new Intl.DateTimeFormat(undefined, { month: "short" }),
  long: new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }),
};

/** Where the column is, and what it last came to by itself. The Timeline keeps it for Back. */
export interface CalendarPlace {
  top: number;
  month: MonthKey | null;
  opened: { day: DayKey } | null;
}

/**
 * A month's dots, in their places in the whole grid: one drawn shape per strength, and a button
 * over each day that has something. So years of empty days cost nothing, and a month is drawn
 * again only when the counts change or Tab's day moves in or out of it.
 */
const MonthDots = memo(function MonthDots({
  days,
  counts,
  today,
  tabStop,
  opened,
}: {
  days: CalendarMonth["days"];
  counts: TimelineCounts;
  today: DayKey;
  /** The day Tab goes to, when it is one of these. */
  tabStop: DayKey | null;
  /** The day last opened from the list, when it is one of these. */
  opened: DayKey | null;
}) {
  const shapes = DOTS.map(() => "");
  for (const { day, row, col } of days) {
    shapes[dotStep(counts.days.get(day)?.count ?? 0, counts.busiestDay)] += circle(col, row);
  }
  const ring = days.find((d) => d.day === today);
  return (
    <>
      <svg aria-hidden className="pointer-events-none absolute top-0 left-0 size-px overflow-visible">
        {shapes.map((d, step) => d && <path key={step} d={d} data-step={step} className={DOTS[step]} />)}
        {ring && (
          <circle
            data-today
            cx={center(ring.col)}
            cy={center(ring.row)}
            r={RADIUS + 2.2}
            className="fill-none stroke-foreground"
          />
        )}
      </svg>
      {days.map(({ day, row, col }) => {
        const made = counts.days.get(day);
        if (!made) return null;
        return (
          <button
            key={day}
            type="button"
            data-dot={day}
            data-opened={day === opened || undefined}
            tabIndex={day === tabStop ? 0 : -1}
            aria-label={`${dayName.format(dateOf(day))}, ${items(made.count)}`}
            className={cn(
              "absolute cursor-pointer rounded-full ring-primary ring-inset",
              day === opened ? "ring-1" : "hover:ring-1",
            )}
            style={{ left: col * PITCH, top: row * PITCH, width: PITCH, height: PITCH }}
          />
        );
      })}
    </>
  );
});

/**
 * The calendar beside the Timeline: a dot per day, stronger the more was made that day, from today
 * at the top back to the first Object, in a grid that breaks only between years. A month's name is
 * beside the row where the month begins from the top.
 * Choosing a day or a month takes the list there, and the month being read has the brighter name.
 * Pointing at a month's name shows where the month starts and ends, and pointing at a day what was
 * made then.
 *
 * Two tab stops, however long it is: one among the month names and one among the days, with arrow
 * keys inside each.
 */
export default function TimelineCalendar({
  counts,
  today,
  current,
  opened,
  place,
  onJump,
}: {
  /** With at least one day in it. */
  counts: TimelineCounts;
  today: DayKey;
  /** The month at the top of the list. */
  current: MonthKey | null;
  /** The day last opened from the list. A new object is a new opening. */
  opened: { day: DayKey } | null;
  /** Kept outside, because this column leaves with the Timeline and in a narrow window. */
  place: RefObject<CalendarPlace>;
  onJump: (target: Place) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  /** Days with something in them, newest first. */
  const busy = useMemo(
    () => [...counts.days.keys()].filter((d) => d <= today && d >= FIRST_DAY).sort().reverse(),
    [counts, today],
  );
  const oldest = busy.at(-1) ?? today;
  const months = useMemo(() => calendarMonths(today, oldest, firstDayOfWeek()), [today, oldest]);

  const [visited, setVisited] = useState<DayKey | null>(null);
  const dayStop = visited !== null && counts.days.has(visited) ? visited : (busy[0] ?? null);
  const monthStop = months.some((m) => m.month === current) ? current : months[0].month;

  // The column is the user's. It moves itself at two moments only: when the list goes to another month,
  // unless the mouse or the keyboard is in the column, and when a row is opened, to its day. New
  // counts leave it alone, and so does the mouse leaving it.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const nav = navRef.current!;
    // Back where it was, without a glide.
    const smooth = mounted.current && !lessMotion();
    if (!mounted.current) nav.scrollTop = place.current.top;
    mounted.current = true;

    // At the top of the page the column starts lower down, and ends below the window.
    const shown = Math.min(nav.clientHeight, window.innerHeight - nav.getBoundingClientRect().top);
    /** With some of the weeks around them, so they aren't pressed against an edge. */
    const showRows = (first: number, last: number) => {
      const top = Math.max(0, (first - 3) * PITCH);
      const to = Math.min(top, Math.max(nav.scrollTop, (last + 4) * PITCH - shown));
      if (Math.abs(to - nav.scrollTop) >= 1) nav.scrollTo({ top: to, behavior: smooth ? "smooth" : "auto" });
    };

    if (place.current.month !== current) {
      place.current.month = current;
      const month = months.find((m) => m.month === current);
      if (month && !nav.matches(":hover") && !nav.querySelector(":focus-visible")) showRows(month.top, month.bottom);
    }
    if (place.current.opened !== opened) {
      place.current.opened = opened;
      const row = months.flatMap((m) => m.days).find((d) => d.day === opened?.day)?.row;
      if (row === undefined) return;
      // Half a row more at the bottom, for the margin above the first.
      const inView = row * PITCH >= nav.scrollTop && (row + 1.5) * PITCH <= nav.scrollTop + shown;
      if (!inView) showRows(row, row);
    }
  }, [current, opened, months, place]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const { dot, name } = (e.target as HTMLElement).dataset;
    let next: string | null = null;
    if (dot) {
      next = dayForKey(busy, dot, e.key);
      if (next) setVisited(next);
    } else if (name) {
      const at = months.findIndex((m) => m.month === name);
      const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: months.length - 1 }[e.key];
      if (to !== undefined) next = months[to]?.month ?? name;
    }
    if (next === null) return;
    e.preventDefault(); // or the arrow scrolls the page as well
    const nav = navRef.current!;
    const to = nav.querySelector<HTMLElement>(dot ? `[data-dot="${next}"]` : `[data-name="${next}"]`);
    if (!to) return;
    // The browser would scroll the page too, and stop the list on its way somewhere.
    to.focus({ preventScroll: true });
    const [box, at] = [nav.getBoundingClientRect(), to.getBoundingClientRect()];
    const under = at.bottom - Math.min(box.bottom, window.innerHeight);
    if (at.top < box.top) nav.scrollTop -= box.top - at.top + 2 * PITCH;
    else if (under > 0) nav.scrollTop += under + 2 * PITCH;
  };

  const onClick = (e: React.MouseEvent) => {
    const { dot, name } = (e.target as HTMLElement).dataset;
    if (dot) {
      setVisited(dot);
      onJump(dot);
    } else if (name) {
      // A month with nothing in it goes to the next older one that has something.
      const month = counts.months.find((m) => m <= name);
      if (month) onJump(month);
    }
  };

  return (
    <nav
      ref={navRef}
      aria-label="Calendar"
      onClick={onClick}
      onKeyDown={onKeyDown}
      onScroll={(e) => {
        place.current.top = e.currentTarget.scrollTop;
      }}
      // Its end doesn't scroll the page along. Only while it can scroll: Chromium holds the wheel on a
      // short calendar as well, and the mouse is over it after every click on a day.
      onPointerEnter={({ currentTarget: nav }) => {
        nav.style.overscrollBehaviorY = nav.scrollHeight > nav.clientHeight ? "contain" : "auto";
      }}
      className="group/calendar sticky top-4 -mt-3 max-h-[calc(100vh-1rem)] w-40 shrink-0 overflow-y-auto [&:not(:hover)::-webkit-scrollbar-thumb]:bg-transparent!"
    >
      {/* The margin is room for the ring on today, and at the bottom for the last weeks to be
          scrolled above the window's edge while the page is at its top. */}
      <div className="relative m-1 mb-32" style={{ height: (months[months.length - 1].bottom + 1) * PITCH }}>
        {months.map((m, i) => {
          const { month, top, nameRow, newYear, days } = m;
          const older = months[i + 1];
          const date = dateOf(month);
          return (
            <Fragment key={month}>
              {newYear && (
                <div
                  aria-hidden
                  data-year
                  className="absolute flex items-end pb-1 text-sm font-medium text-foreground"
                  style={{ left: center(0) - RADIUS, top: (top - YEAR_GAP) * PITCH, height: YEAR_GAP * PITCH }}
                >
                  {month.slice(0, 4)}
                </div>
              )}
              <div
                role="group"
                aria-label={monthName.long.format(date)}
                data-calendar-month={month}
                className={cn("group/month", FADE, OTHER_MONTH)}
              >
                <button
                  type="button"
                  data-name={month}
                  tabIndex={month === monthStop ? 0 : -1}
                  aria-current={month === current ? "true" : undefined}
                  aria-label={monthName.long.format(date)}
                  className={cn(
                    "absolute flex cursor-pointer items-center rounded-sm px-1 text-xs font-medium whitespace-nowrap",
                    month === current ? "text-foreground" : "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  style={{ left: 7 * PITCH + 4, top: nameRow * PITCH, height: PITCH }}
                >
                  {monthName.short.format(date)}
                </button>
                <MonthDots
                  days={days}
                  counts={counts}
                  today={today}
                  tabStop={dayStop !== null && monthOf(dayStop) === month ? dayStop : null}
                  opened={opened !== null && monthOf(opened.day) === month ? opened.day : null}
                />
                <svg aria-hidden className="pointer-events-none absolute top-0 left-0 size-px overflow-visible">
                  <path
                    data-lines
                    d={(i > 0 ? lineAbove(m) : "") + (older ? lineBelow(m, older) : "")}
                    strokeWidth={1.2}
                    className={cn("fill-none stroke-primary/70", FADE, LINES)}
                  />
                </svg>
              </div>
            </Fragment>
          );
        })}
      </div>
      <DayCard calendar={navRef} days={counts.days} today={today} />
    </nav>
  );
}
