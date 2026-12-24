import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { objectTypeCount } from "../lib/objectTypeLabel";
import {
  calendarMonths,
  dateOf,
  dayForKey,
  dotStep,
  firstDayOfWeek,
  monthOf,
  type CalendarMonth,
  type DayKey,
  type MonthKey,
  type Place,
  type TimelineCounts,
} from "../lib/timelineBuckets";

/** From one dot to the next, across and down, and a dot's radius, in px. */
const PITCH = 15.5;
const RADIUS = 5.5;

/** One hue, by how busy the day was (`dotStep`). The first is a day with nothing in it. */
const DOTS = ["fill-foreground/10", "fill-primary/32", "fill-primary/55", "fill-primary/78", "fill-primary"];

const center = (n: number) => (n + 0.5) * PITCH;
const circle = (col: number, row: number) =>
  `M${center(col) - RADIUS} ${center(row)}a${RADIUS} ${RADIUS} 0 1 0 ${2 * RADIUS} 0a${RADIUS} ${RADIUS} 0 1 0 ${-2 * RADIUS} 0`;

/** The line above a month: under the newer month's days, with a step where they share a week. */
function lineAbove({ days: [{ row, col }] }: CalendarMonth): string {
  const [top, right] = [row * PITCH, 7 * PITCH];
  if (col === 6) return `M0 ${top}H${right}`;
  const step = (col + 1) * PITCH;
  return `M0 ${top}H${step - 4}q4 0 4 4V${top + PITCH - 4}q0 4 4 4H${right}`;
}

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
const dayName = {
  short: new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }),
  shortYear: new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
  long: new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
};
const monthName = {
  short: new Intl.DateTimeFormat(undefined, { month: "short" }),
  shortYear: new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" }),
  long: new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }),
};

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
}: {
  days: CalendarMonth["days"];
  counts: TimelineCounts;
  today: DayKey;
  /** The day Tab goes to, when it is one of these. */
  tabStop: DayKey | null;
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
        const date = dateOf(day);
        const name = day.slice(0, 4) === today.slice(0, 4) ? dayName.short : dayName.shortYear;
        return (
          <button
            key={day}
            type="button"
            data-dot={day}
            tabIndex={day === tabStop ? 0 : -1}
            aria-label={`${dayName.long.format(date)}, ${items(made.count)}`}
            title={[name.format(date), items(made.count), ...made.types.map((t) => objectTypeCount(t.type, t.count))].join("\n")}
            className="absolute cursor-pointer rounded-full hover:ring-1 hover:ring-primary hover:ring-inset"
            style={{ left: col * PITCH, top: row * PITCH, width: PITCH, height: PITCH }}
          />
        );
      })}
    </>
  );
});

/**
 * The calendar beside the Timeline: a dot per day, stronger the more was made that day, from today
 * at the top back to the first Object, in one unbroken grid. A month's name is beside the row where
 * the month begins from the top.
 * Choosing a day or a month takes the list there, and the month being read has the brighter name.
 * Pointing at a month's name shows where the month starts and ends.
 *
 * Two tab stops, however long it is: one among the month names and one among the days, with arrow
 * keys inside each.
 */
export default function TimelineCalendar({
  counts,
  today,
  current,
  onJump,
}: {
  /** With at least one day in it. */
  counts: TimelineCounts;
  today: DayKey;
  /** The month at the top of the list. */
  current: MonthKey | null;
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

  /** Brings the current month into view by scrolling this column alone, but never while the mouse
   *  or the keyboard is in it: the dots would move away from under the pointer. */
  const follow = useCallback(() => {
    const nav = navRef.current;
    const month = months.find((m) => m.month === current);
    if (!nav || !month || nav.matches(":hover") || nav.querySelector(":focus-visible")) return;
    // With some of the months around it, so it isn't pressed against an edge.
    const top = Math.max(0, (month.top - 3) * PITCH);
    const bottom = (month.bottom + 4) * PITCH;
    // At the top of the page the column starts lower down, and ends below the window.
    const shown = Math.min(nav.clientHeight, window.innerHeight - nav.getBoundingClientRect().top);
    const to = Math.min(top, Math.max(nav.scrollTop, bottom - shown));
    if (Math.abs(to - nav.scrollTop) < 1) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    nav.scrollTo({ top: to, behavior: still ? "auto" : "smooth" });
  }, [current, months]);
  useEffect(follow, [follow]);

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
    navRef.current?.querySelector<HTMLElement>(dot ? `[data-dot="${next}"]` : `[data-name="${next}"]`)?.focus();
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
      data-tip-beside
      data-tip-side="left"
      onClick={onClick}
      onKeyDown={onKeyDown}
      onPointerLeave={follow}
      // After the focus has moved, or the element losing it still counts.
      onBlur={() => setTimeout(follow, 0)}
      className="group/calendar sticky top-4 max-h-[calc(100vh-1rem)] w-48 shrink-0 overflow-y-auto [&:not(:hover)::-webkit-scrollbar-thumb]:bg-transparent!"
    >
      {/* The margin is room for the ring on today, and at the bottom for the last weeks to be
          scrolled above the window's edge while the page is at its top. */}
      <div className="relative m-1 mb-32" style={{ height: (months[months.length - 1].bottom + 1) * PITCH }}>
        {months.map((m, i) => {
          const { month, nameRow, days } = m;
          const older = months[i + 1];
          const date = dateOf(month);
          const newYear = month.slice(0, 4) !== (months[i - 1]?.month ?? today).slice(0, 4);
          return (
            <div
              key={month}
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
                {(newYear ? monthName.shortYear : monthName.short).format(date)}
              </button>
              <MonthDots
                days={days}
                counts={counts}
                today={today}
                tabStop={dayStop !== null && monthOf(dayStop) === month ? dayStop : null}
              />
              <svg aria-hidden className="pointer-events-none absolute top-0 left-0 size-px overflow-visible">
                <path
                  data-lines
                  d={(i > 0 ? lineAbove(m) : "") + (older ? lineAbove(older) : "")}
                  strokeWidth={1.2}
                  className={cn("fill-none stroke-primary/70", FADE, LINES)}
                />
              </svg>
            </div>
          );
        })}
      </div>
    </nav>
  );
}
