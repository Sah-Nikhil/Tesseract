import type { TesseractObject } from '@tesseract/shared';

// v0.11 D5, ported from desktop's v0.9 Timeline (apps/desktop/src-tauri deferred
// this to the client for the same reason here: "Today" is a local-timezone
// concept, and computing it client-side avoids UTC-boundary bugs.
export interface TimelineSection {
  title: string;
  data: TesseractObject[];
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function bucketTimeline(objects: TesseractObject[]): TimelineSection[] {
  const now = Date.now();
  const today = startOfDay(now);
  const yesterday = today - 86_400_000;
  const weekAgo = today - 7 * 86_400_000;
  const thisYear = new Date(now).getFullYear();

  const buckets = new Map<string, TesseractObject[]>();
  const order: string[] = [];
  const push = (label: string, obj: TesseractObject) => {
    if (!buckets.has(label)) {
      buckets.set(label, []);
      order.push(label);
    }
    buckets.get(label)!.push(obj);
  };

  for (const obj of objects) {
    const day = startOfDay(obj.createdAt);
    const date = new Date(obj.createdAt);
    if (day === today) push('Today', obj);
    else if (day === yesterday) push('Yesterday', obj);
    else if (day > weekAgo) push('This Week', obj);
    else if (date.getFullYear() === thisYear) push(date.toLocaleString(undefined, { month: 'long' }), obj);
    else push(String(date.getFullYear()), obj);
  }

  return order.map((title) => ({ title, data: buckets.get(title)! }));
}
