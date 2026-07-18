// Day separators for the Capture Stream's inverted FlatList. Pure (no native
// imports) for the same reason as timeline-buckets.ts: "Today" is a
// local-timezone concept, and jest can cover the boundary math.
//
// The list is inverted with newest-first data — data[0] renders at the BOTTOM.
// A day's Marker must render above that day's bubbles, so in array order it
// goes AFTER the last (oldest) item of that day.

export type StreamRow<T> =
  | { kind: 'object'; key: string; object: T }
  | { kind: 'marker'; key: string; label: string };

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function dayLabel(ms: number, now: number): string {
  const day = startOfDay(ms);
  const today = startOfDay(now);
  if (day === today) return 'Today';
  if (day === today - 86_400_000) return 'Yesterday';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? null : { year: 'numeric' }),
  });
}

/** `objects` newest-first (listCaptureStream's order); returns rows for the
 * inverted FlatList with one Marker per calendar day. */
export function sectionCaptureStream<T extends { id: string; createdAt: number }>(
  objects: T[],
  now = Date.now(),
): Array<StreamRow<T>> {
  const rows: Array<StreamRow<T>> = [];
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    rows.push({ kind: 'object', key: obj.id, object: obj });
    const next = objects[i + 1];
    const day = startOfDay(obj.createdAt);
    if (!next || startOfDay(next.createdAt) !== day) {
      rows.push({ kind: 'marker', key: `day-${day}`, label: dayLabel(obj.createdAt, now) });
    }
  }
  return rows;
}
