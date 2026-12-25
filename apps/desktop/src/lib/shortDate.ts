/** The last millisecond of a day, for a range that includes it. Not +24 h: some days are 23 or 25. */
export const endOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1;

/** A date for a list row: "Sep 15", with the year only when it isn't this year. */
export function shortDate(ts: number, now: Date = new Date()): string {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
