/** A date for a list row: "Sep 15", with the year only when it isn't this year. */
export function shortDate(ts: number, now: Date = new Date()): string {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
