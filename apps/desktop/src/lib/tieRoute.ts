import type { Point, Rect, ZoomDetail } from "./canvasView";
import { chain, isWithin, outermost, type Place, type Touch, type Picked } from "./ties";

/**
 * v0.44: the way a tie's line takes across the Inbox. It runs only in the gaps between boxes and
 * cards, with as few turns as it can, like a line on an underground map, and never through a box's
 * name. World coordinates in and out; nothing here touches the DOM.
 */

/** What a line starts or ends on. `box`: the box it lies in. */
export type End = Rect & { key: string; box: string | null; card: boolean };

/** A turn costs as much as this many world px of extra way. */
const TURN = 140;
/** How far from a thing a line passes it: half of the gap the layout leaves there. */
const BOX_GAP = 28;
const INNER_GAP = 12;
const CARD_GAP = 10;
const NAME_GAP = 8;

const cardsShown = (detail: ZoomDetail) => detail === "titles" || detail === "full";

/** A line ends on the smallest thing that can be read at this zoom: the card, else its box. */
export function endFor(place: Place, detail: ZoomDetail, card: string | null, box: string | null): End | null {
  const c = card ? place.cards.get(card) : undefined;
  if (c && (cardsShown(detail) || !c.box)) return { x: c.x, y: c.y, w: c.w, h: c.h, key: c.id, box: c.box, card: true };
  const at = c ? c.box : box;
  const b = place.boxes.get((detail === "boxes" ? outermost(place, at) : at) ?? "");
  return b ? { x: b.x, y: b.y, w: b.w, h: b.h, key: b.id, box: b.parent, card: false } : null;
}

const boxEnd = (place: Place, id: string): End => {
  const b = place.boxes.get(id)!;
  return { x: b.x, y: b.y, w: b.w, h: b.h, key: id, box: b.parent, card: false };
};

/** Both ends of the line for one row, or null when there is none to draw: the same thing at both ends. */
export function endsFor(place: Place, detail: ZoomDetail, picked: Picked, touch: Touch): [End, End] | null {
  let from = picked.kind === "card" ? endFor(place, detail, picked.id, null) : endFor(place, detail, null, picked.id);
  let to = endFor(place, detail, touch.card, touch.box);
  if (!from || !to) return null;
  // Between two inner boxes the outer ones are joined: the strip inside a tray is too thin for a line.
  if (detail === "inner" && !from.card && !to.card) {
    const up = (id: string, other: string) => {
      const path = chain(place, id);
      return boxEnd(place, [...path].reverse().find((b) => !isWithin(place, other, b)) ?? id);
    };
    [from, to] = [up(from.key, to.key), up(to.key, from.key)];
  }
  return from.key === to.key ? null : [from, to];
}

/** `names`: where each box's name is written, in world px. Null when there is no way to draw: one end
 *  lies on the other, like two overlapping cards, or a box inside the box it is tied to. */
export function routeTie(place: Place, detail: ZoomDetail, names: Map<string, Rect>, from: End, to: End): Point[] | null {
  // Side by side, or one above the other: lined up first, so the line comes out straight.
  const straight = findWay(place, detail, names, from, to, true);
  return straight && straight.length > 2 ? findWay(place, detail, names, from, to, false) : straight;
}

type Obstacle = { x0: number; y0: number; x1: number; y1: number; gap: number };
const round = (v: number) => Math.round(v * 10) / 10;
const lines = (values: number[]) => [...new Set(values.map(round))].sort((a, b) => a - b);

function obstaclesFor(place: Place, detail: ZoomDetail, names: Map<string, Rect>, from: End, to: End): Obstacle[] {
  const open = new Set([...chain(place, from.box), ...chain(place, to.box)]);
  const out: Obstacle[] = [];
  const put = (id: string, r: Rect, gap: number) => {
    if (id !== from.key && id !== to.key && !open.has(id))
      out.push({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h, gap });
  };
  for (const b of place.boxes.values())
    if (!b.parent) put(b.id, b, BOX_GAP);
    else if (open.has(b.parent)) put(b.id, b, INNER_GAP);
  for (const id of open) {
    const n = names.get(id);
    if (n) out.push({ x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + n.h, gap: NAME_GAP });
  }
  for (const c of place.cards.values())
    if (!c.box || (cardsShown(detail) && open.has(c.box))) put(c.id, c, CARD_GAP);
  return out;
}

function findWay(
  place: Place,
  detail: ZoomDetail,
  names: Map<string, Rect>,
  from: End,
  to: End,
  lineUp: boolean,
): Point[] | null {
  const obstacles = obstaclesFor(place, detail, names, from, to);
  const a = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const z = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  // Right of a name, so a line from above never lands on it; the middle when there is no room there.
  const beside = (e: End) => {
    const n = names.get(e.key);
    if (!n) return -Infinity;
    const x = Math.min(n.x + n.w + n.h, e.x + e.w - n.h * 0.6);
    return x > e.x + e.w / 2 && x >= n.x + n.w + n.h * 0.6 ? x : -Infinity;
  };
  a.x = Math.max(a.x, beside(from));
  z.x = Math.max(z.x, beside(to));
  if (lineUp) {
    const right = Math.max(beside(from), beside(to));
    for (const [at, size] of [["x", "w"], ["y", "h"]] as const) {
      const edge = (e: End) => Math.min(e.card ? 30 : 60, e[size] / 3);
      let lo = Math.max(from[at] + edge(from), to[at] + edge(to));
      let hi = Math.min(from[at] + from[size] - edge(from), to[at] + to[size] - edge(to));
      // A long name may push the line nearer to the corner than it would go by itself.
      if (at === "x" && right < Math.min(from.x + from.w, to.x + to.w) - 12) {
        lo = Math.max(lo, right);
        hi = Math.max(hi, right);
      }
      if (hi >= lo) a[at] = z[at] = Math.max(lo, Math.min(hi, from[size] < to[size] ? a[at] : z[at]));
    }
  }

  // A grid of the lines halfway through every gap; the cheapest path over it (Dijkstra).
  const xs = lines([a.x, z.x, ...obstacles.flatMap((o) => [o.x0 - o.gap, o.x1 + o.gap])]);
  const ys = lines([a.y, z.y, ...obstacles.flatMap((o) => [o.y0 - o.gap, o.y1 + o.gap])]);
  const w = xs.length;
  const h = ys.length;
  const noRight = new Uint8Array(w * h);
  const noDown = new Uint8Array(w * h);
  /** Nothing passes through; `col` and `row` are the two lines an end may be entered along. */
  const block = (o: Omit<Obstacle, "gap">, col: number, row: number) => {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const x = xs[i];
        const y = ys[j];
        if (j !== row && y > o.y0 + 1 && y < o.y1 - 1 && i + 1 < w && x < o.x1 - 1 && xs[i + 1] > o.x0 + 1)
          noRight[j * w + i] = 1;
        if (i !== col && x > o.x0 + 1 && x < o.x1 - 1 && j + 1 < h && y < o.y1 - 1 && ys[j + 1] > o.y0 + 1)
          noDown[j * w + i] = 1;
      }
  };
  for (const o of obstacles) block(o, -1, -1);
  const start = [xs.indexOf(round(a.x)), ys.indexOf(round(a.y))];
  const goal = [xs.indexOf(round(z.x)), ys.indexOf(round(z.y))];
  for (const [e, at] of [[from, start], [to, goal]] as const)
    block({ x0: e.x, y0: e.y, x1: e.x + e.w, y1: e.y + e.h }, at[0], at[1]);

  // A state is a grid point and the direction it was reached in: 0 across, 1 down.
  const cost = new Float64Array(w * h * 2).fill(Infinity);
  const came = new Int32Array(w * h * 2).fill(-1);
  const queue = new Heap();
  const end = goal[1] * w + goal[0];
  for (const d of [0, 1]) {
    const s = (start[1] * w + start[0]) * 2 + d;
    cost[s] = 0;
    queue.push(0, s);
  }
  let last = -1;
  for (let next = queue.pop(); next; next = queue.pop()) {
    const [c, s] = next;
    if (c > cost[s]) continue;
    const p = s >> 1;
    if (p === end) {
      last = s;
      break;
    }
    const i = p % w;
    const j = (p - i) / w;
    const go = (q: number, d: number, length: number) => {
      const total = c + length + (d !== (s & 1) ? TURN : 0);
      const k = q * 2 + d;
      if (total >= cost[k] - 1e-6) return;
      cost[k] = total;
      came[k] = s;
      queue.push(total, k);
    };
    if (i + 1 < w && !noRight[p]) go(p + 1, 0, xs[i + 1] - xs[i]);
    if (i > 0 && !noRight[p - 1]) go(p - 1, 0, xs[i] - xs[i - 1]);
    if (j + 1 < h && !noDown[p]) go(p + w, 1, ys[j + 1] - ys[j]);
    if (j > 0 && !noDown[p - w]) go(p - w, 1, ys[j] - ys[j - 1]);
  }

  let path: Point[] = [];
  for (let s = last; s >= 0; s = came[s]) {
    const p = s >> 1;
    path.push({ x: xs[p % w], y: ys[Math.floor(p / w)] });
  }
  path.reverse();
  // Walled in, which a hand-placed board can do: straight across rather than no line.
  if (path.length < 2) path = [a, z];
  path = path.filter((p, i) => i === 0 || p.x !== path[i - 1].x || p.y !== path[i - 1].y);
  // Both ends came out on one point.
  if (path.length < 2) return null;
  path = path.filter((p, i) => {
    const before = path[i - 1];
    const after = path[i + 1];
    return !before || !after || !((before.x === p.x && p.x === after.x) || (before.y === p.y && p.y === after.y));
  });
  return leave(leave(path, from).reverse(), to).reverse();
}

/** Cut the part inside `r` off the start, so the path begins on its edge. */
function leave(path: Point[], r: Rect): Point[] {
  const inside = (p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  let i = 0;
  while (path.length - i > 2 && inside(path[i + 1])) i++;
  const [p, q] = [path[i], path[i + 1]];
  const edge =
    Math.abs(q.x - p.x) > Math.abs(q.y - p.y)
      ? { x: q.x > p.x ? r.x + r.w : r.x, y: p.y }
      : { x: p.x, y: q.y > p.y ? r.y + r.h : r.y };
  return [edge, ...path.slice(i + 1)];
}

class Heap {
  private items: [number, number][] = [];
  push(cost: number, state: number) {
    let i = this.items.length;
    this.items.push([cost, state]);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.items[up][0] <= cost) break;
      this.items[i] = this.items[up];
      i = up;
    }
    this.items[i] = [cost, state];
  }
  pop(): [number, number] | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length === 0 || !last) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.items.length) break;
      if (c + 1 < this.items.length && this.items[c + 1][0] < this.items[c][0]) c++;
      if (this.items[c][0] >= last[0]) break;
      this.items[i] = this.items[c];
      i = c;
    }
    this.items[i] = last;
    return top;
  }
}

// --- Drawing a path that is already in screen px ---------------------------------------------

export const pathLength = (path: readonly Point[]): number =>
  path.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - path[i].x, p.y - path[i].y), 0);

type Segment = { line: number; at: number; dx: number; dy: number; fixed: number; lo: number; hi: number };
const FACING = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** Where `b` turns off from the way `a` goes: negative when `a` ends up on the left of `b`. */
function leftOf(a: readonly Point[], b: readonly Point[]): number {
  const facing = (p: readonly Point[], i: number) => {
    const [dx, dy] = [Math.sign(Math.round(p[i + 1].x - p[i].x)), Math.sign(Math.round(p[i + 1].y - p[i].y))];
    return FACING.findIndex((f) => f[0] === dx && f[1] === dy);
  };
  const length = (p: readonly Point[], i: number) => Math.hypot(p[i + 1].x - p[i].x, p[i + 1].y - p[i].y);
  for (let i = 0; i + 1 < a.length && i + 1 < b.length; i++) {
    const [fa, fb] = [facing(a, i), facing(b, i)];
    const turn = (f: number, before: number) => ((f - before + 5) % 4) - 1;
    if (fa !== fb) return i === 0 ? 0 : turn(fa, facing(a, i - 1)) - turn(fb, facing(b, i - 1));
    const [la, lb] = [length(a, i), length(b, i)];
    if (Math.abs(la - lb) < 1) continue;
    // The shorter one turns first, while the other goes straight on.
    if (la < lb) return i + 2 < a.length ? turn(facing(a, i + 1), fa) : 0;
    return i + 2 < b.length ? -turn(facing(b, i + 1), fb) : 0;
  }
  return 0;
}

/**
 * Lines that run through one gap get a lane each, `gap` px apart (less when `room` is short), so that
 * each keeps its own stroke. They leave in the order they turn off, so no two cross. Screen px.
 */
export function inLanes(paths: readonly (readonly Point[])[], gap: number, room: number): Point[][] {
  const out = paths.map((p) => p.map((q) => ({ ...q })));
  const segments: Segment[] = paths.flatMap((p, line) =>
    p.slice(1).map((b, at) => {
      const a = p[at];
      const flat = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
      return {
        line,
        at,
        dx: flat ? Math.sign(b.x - a.x) : 0,
        dy: flat ? 0 : Math.sign(b.y - a.y),
        fixed: flat ? a.y : a.x,
        lo: flat ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        hi: flat ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
      };
    }),
  );
  const meets = (a: Segment, b: Segment) =>
    a.line !== b.line && (a.dx === 0) === (b.dx === 0) && Math.abs(a.fixed - b.fixed) < 3 && Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 1;
  const done = new Set<Segment>();
  for (const first of segments) {
    if (done.has(first)) continue;
    const group = [first];
    done.add(first);
    for (const s of group)
      for (const t of segments)
        if (!done.has(t) && meets(s, t)) {
          done.add(t);
          group.push(t);
        }
    if (group.length < 2) continue;
    group.sort((a, b) => leftOf(paths[a.line], paths[b.line]) || a.line - b.line);
    // Where they leave the picked card or box there is the whole edge, so room for every arrow and dot.
    const step = group.every((s) => s.at === 0) ? gap * 2 : Math.min(gap, room / (group.length - 1));
    group.forEach((s, i) => {
      const by = (i - (group.length - 1) / 2) * step;
      // To the right of the way it goes; y points down.
      for (const p of [out[s.line][s.at], out[s.line][s.at + 1]]) {
        p.x -= s.dy * by;
        p.y += s.dx * by;
      }
    });
  }
  return out;
}

/** Take `by` px off the end of a path, but always leave a stub that shows which way it goes. */
export function shorten(path: readonly Point[], by: number): Point[] {
  const out = [...path];
  while (out.length > 1) {
    const p = out[out.length - 2];
    const q = out[out.length - 1];
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (length > by || out.length === 2) {
      const k = length === 0 ? 0 : Math.max(Math.min(1, 2 / length), 1 - by / length);
      out[out.length - 1] = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
      return out;
    }
    by -= length;
    out.pop();
  }
  return out;
}

/** The first stretch of a path for which `ok` holds, and whether that was not all of it. */
export function visiblePart(path: readonly Point[], ok: (p: Point) => boolean): { path: Point[]; cut: boolean } {
  const out: Point[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4) || 1;
    for (let k = 1; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      if (!ok(p)) return { path: [...out, p], cut: true };
    }
    out.push(b);
  }
  return { path: out, cut: false };
}

/** An SVG path with its corners rounded. */
export function svgPath(path: readonly Point[], radius = 10): string {
  const at = (p: Point) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  let d = `M${at(path[0])}`;
  for (let i = 1; i < path.length - 1; i++) {
    const [a, b, c] = [path[i - 1], path[i], path[i + 1]];
    const before = Math.hypot(b.x - a.x, b.y - a.y);
    const after = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, before / 2, after / 2);
    if (r < 0.5) d += `L${at(b)}`;
    else {
      const p = { x: b.x - ((b.x - a.x) / before) * r, y: b.y - ((b.y - a.y) / before) * r };
      const q = { x: b.x + ((c.x - b.x) / after) * r, y: b.y + ((c.y - b.y) / after) * r };
      d += `L${at(p)}Q${at(b)} ${at(q)}`;
    }
  }
  return `${d}L${at(path[path.length - 1])}`;
}

/** The middle of the longest straight piece: where the word goes, if `w` × `h` fits along it. */
export function wordSpot(path: readonly Point[], w: number, h: number): Point | null {
  let best: { p: Point; length: number } | null = null;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const flat = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    // Enough line must stay in sight on both sides of the word to show its stroke.
    if (length < (flat ? w : h) + 36 || (best && best.length >= length)) continue;
    best = { p: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, length };
  }
  return best?.p ?? null;
}

const apart = (a: Rect, b: Rect, gap = 0) =>
  a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;

/**
 * Where the pill at a cut line goes: at the line's end `at`, on nothing in `taken`. A long name is
 * cut short before the pill leaves its line; crossing one of `lines` counts as a small move away.
 */
export function pillSpot(
  at: Point,
  size: { w: number; h: number; min: number },
  within: Rect,
  taken: readonly Rect[],
  lines: readonly Rect[],
): Rect {
  const { h } = size;
  const gap = 6;
  const near = taken.filter((t) => !apart(t, { x: at.x, y: at.y, w: 0, h: 0 }, size.w + 40));
  const into = (v: number, from: number, room: number) => Math.max(from, Math.min(from + room, v));
  let best: { r: Rect; cost: number } | null = null;
  for (const part of [1, 0.85, 0.7, 0.55]) {
    const w = Math.min(size.w, Math.max(size.min, size.w * part));
    const xs = [at.x - w / 2, ...near.flatMap((t) => [t.x + t.w + gap, t.x - w - gap])];
    const ys = [at.y - h / 2, ...near.flatMap((t) => [t.y + t.h + gap, t.y - h - gap])];
    for (const x0 of xs)
      for (const y0 of ys) {
        const r = { x: into(x0, within.x, within.w - w), y: into(y0, within.y, within.h - h), w, h };
        const away = Math.hypot(Math.max(r.x - at.x, 0, at.x - r.x - w), Math.max(r.y - at.y, 0, at.y - r.y - h));
        const cost = away + (size.w - w) * 0.1 + 12 * lines.filter((l) => !apart(l, r)).length;
        if ((!best || cost < best.cost) && taken.every((t) => apart(t, r, gap - 0.5))) best = { r, cost };
      }
  }
  const w = size.w;
  return best?.r ?? { x: into(at.x - w / 2, within.x, within.w - w), y: into(at.y - h / 2, within.y, within.h - h), w, h };
}
