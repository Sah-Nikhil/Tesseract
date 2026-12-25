import type { GraphCamera } from "./contract";

/** World space: the Vault is a globe of radius 1, `y` points up, yaw turns it about `y`. */
export type Vec3 = [number, number, number];

/** How far round the globe a container sits from the middle of its own fan. */
export const HUB_OFFSET = 1.02;
const HUB_COS = Math.cos(HUB_OFFSET);
const HUB_SIN = Math.sin(HUB_OFFSET);
/** Depth of a fan's S-shape. It is what a fan still shows when it is turned edge-on. */
export const FAN_TWIST = 0.34;
/** The furthest a fan reaches towards a pole. */
export const FAN_REACH = 1.2;
export const MAX_PITCH = 1.25;
export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 9;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeOut = (t: number) => 1 - (1 - clamp(t, 0, 1)) ** 3;
export const smooth = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** The same angle as `to`, written so that going there from `from` is at most half a turn. */
export function nearestTurn(from: number, to: number): number {
  const turn = Math.PI * 2;
  return to - Math.round((to - from) / turn) * turn;
}

/** A stable number in [0, 1) for a key. */
export function hash01(key: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One place on a fan facing `azimuth`; `theta` runs from pole to pole and 0 is the middle. */
export function fanPoint(azimuth: number, theta: number, radius: number, twist: number): Vec3 {
  const out = Math.cos(theta) * radius;
  const side = Math.sin(2 * theta) * twist;
  const c = Math.cos(azimuth);
  const s = Math.sin(azimuth);
  return [c * out - s * side, Math.sin(theta) * radius, s * out + c * side];
}

export type View = {
  cosYaw: number;
  sinYaw: number;
  cosPitch: number;
  sinPitch: number;
  /** Pixels per world unit. */
  scale: number;
  x: number;
  y: number;
};

/** Pixels per world unit at zoom 1: the globe with room for labels either side. */
export const fitScale = (width: number, height: number) =>
  Math.max(40, Math.min(width * 0.36, height * 0.42));

export function viewOf(camera: GraphCamera, width: number, height: number): View {
  return {
    cosYaw: Math.cos(camera.yaw),
    sinYaw: Math.sin(camera.yaw),
    cosPitch: Math.cos(camera.pitch),
    sinPitch: Math.sin(camera.pitch),
    scale: fitScale(width, height) * camera.zoom,
    x: width / 2 + camera.panX,
    y: height / 2 + camera.panY,
  };
}

/** Screen x, screen y, and depth (larger is nearer). No perspective, so nothing swells or jumps. */
export function project(view: View, x: number, y: number, z: number, out: Float32Array, at: number) {
  const across = x * view.cosYaw + z * view.sinYaw;
  const near = z * view.cosYaw - x * view.sinYaw;
  out[at] = view.x + across * view.scale;
  out[at + 1] = view.y - (y * view.cosPitch - near * view.sinPitch) * view.scale;
  out[at + 2] = near * view.cosPitch + y * view.sinPitch;
}

/** The same for every point at once. An orbit does this for each point on each frame. */
export function projectAll(view: View, points: Float32Array, out: Float32Array) {
  const { cosYaw, sinYaw, cosPitch, sinPitch, scale } = view;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i];
    const y = points[i + 1];
    const z = points[i + 2];
    const near = z * cosYaw - x * sinYaw;
    out[i] = view.x + (x * cosYaw + z * sinYaw) * scale;
    out[i + 1] = view.y - (y * cosPitch - near * sinPitch) * scale;
    out[i + 2] = near * cosPitch + y * sinPitch;
  }
}

/**
 * The two control points between a container (or the focus) and one tip of its fan, both given as
 * their place in `points`. The first
 * depends only on the hub, so every curve of a fan leaves along the same line and the fan gets
 * one narrow waist; the second leans towards the tip and spreads them again. `sweep` (0 to 1) is
 * how far the waist swings behind the hub: all the way for a full fan, hardly at all for a line or
 * two, which would only look like a hook.
 */
export function fanControls(
  points: Float32Array,
  hub: number,
  tip: number,
  centre: Vec3,
  lane: number,
  sweep: number,
  out: Float32Array,
) {
  const hx = points[hub * 3] - centre[0];
  const hy = points[hub * 3 + 1] - centre[1];
  const hz = points[hub * 3 + 2] - centre[2];
  const reach = Math.sqrt(hx * hx + hz * hz);
  // Which way the fan faces: the hub's own direction, turned back by HUB_OFFSET. Turning the
  // direction itself gives the same answer as going through its angle, without any trigonometry.
  const fx = reach ? (hx * HUB_COS + hz * HUB_SIN) / reach : 0;
  const fz = reach ? (hz * HUB_COS - hx * HUB_SIN) / reach : 0;
  const back = reach * 0.36 * sweep;
  out[0] = centre[0] + hx * 0.12 - fx * back;
  out[1] = centre[1] + hy * 0.4;
  out[2] = centre[2] + hz * 0.12 - fz * back;
  const spread = lane * 0.09 * reach;
  out[3] = centre[0] + (points[tip * 3] - centre[0]) * 0.14 - fz * spread;
  out[4] = centre[1] + (points[tip * 3 + 1] - centre[1]) * 0.6 + spread;
  out[5] = centre[2] + (points[tip * 3 + 2] - centre[2]) * 0.14 + fx * spread;
}

/** A Relationship at rest: through the middle of the globe (`direct` 0) or straight across (1). */
export function linkControls(
  points: Float32Array,
  from: number,
  to: number,
  direct: number,
  lane: number,
  out: Float32Array,
) {
  const dx = points[to * 3] - points[from * 3];
  const dy = points[to * 3 + 1] - points[from * 3 + 1];
  const dz = points[to * 3 + 2] - points[from * 3 + 2];
  // A slight bow, always to the same side of the pair, keeps parallel and reverse rows apart.
  const bow = Math.sqrt(dx * dx + dy * dy + dz * dz) * (0.05 + lane * 0.09);
  for (let i = 0; i < 3; i++) {
    const a = points[from * 3 + i];
    const b = points[to * 3 + i];
    const lift = i === 1 ? bow : 0;
    out[i] = mix(a * 0.3, mix(a, b, 1 / 3) + lift, direct);
    out[i + 3] = mix(b * 0.3, mix(a, b, 2 / 3) + lift, direct);
  }
  if (direct < 1) {
    out[1] += lane * 0.12 * (1 - direct);
    out[4] += lane * 0.12 * (1 - direct);
  }
}

export type LabelBox = {
  id: number;
  /** The point the label belongs to, and that point's radius. */
  x: number;
  y: number;
  gap: number;
  width: number;
  height: number;
  /** 1 writes to the right of the point, -1 to the left. */
  side: number;
};

export type Rect = { id: number; left: number; top: number; right: number; bottom: number };

export function labelRect(box: LabelBox): Rect {
  const left = box.side > 0 ? box.x + box.gap : box.x - box.gap - box.width;
  return {
    id: box.id,
    left,
    top: box.y - box.height / 2,
    right: left + box.width,
    bottom: box.y + box.height / 2,
  };
}

/** Keeps the labels that fit, first come first served, inside the drawing and off `taken`. */
export function placeLabels(boxes: LabelBox[], width: number, height: number, taken: Rect[]): Rect[] {
  const placed: Rect[] = [];
  const clear = (a: Rect, others: Rect[]) => {
    for (const b of others) {
      if (a.id !== b.id && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) return false;
    }
    return true;
  };
  for (const box of boxes) {
    const rect = labelRect(box);
    if (rect.left < 4 || rect.right > width - 4 || rect.top < 4 || rect.bottom > height - 4) continue;
    if (clear(rect, taken) && clear(rect, placed)) placed.push(rect);
  }
  return placed;
}

export type HitPoint = { id: number; x: number; y: number; depth: number; radius: number };

/** The point under the pointer: the closest one, or the one in front when two are as close. */
export function hitPoint(points: Iterable<HitPoint>, x: number, y: number, slack: number): number {
  let best = -1;
  let bestGap = Infinity;
  let bestDepth = -Infinity;
  for (const p of points) {
    const distance = Math.hypot(p.x - x, p.y - y);
    if (distance > p.radius + slack) continue;
    const gap = Math.max(0, distance - p.radius);
    if (gap < bestGap - 1.5 || (gap < bestGap + 1.5 && p.depth > bestDepth)) {
      best = p.id;
      bestGap = gap;
      bestDepth = p.depth;
    }
  }
  return best;
}

/** The pose that shows `points` at this angle, keeping clear of `margin` on each side. */
export function framePoints(
  points: Vec3[],
  yaw: number,
  pitch: number,
  width: number,
  height: number,
  margin: { left: number; right: number; y: number },
  zoom: { min: number; max: number },
): GraphCamera {
  const unit = viewOf({ yaw, pitch, zoom: 1, panX: 0, panY: 0 }, width, height);
  const out = new Float32Array(3);
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const p of points) {
    project(unit, p[0], p[1], p[2], out, 0);
    left = Math.min(left, out[0]);
    right = Math.max(right, out[0]);
    top = Math.min(top, out[1]);
    bottom = Math.max(bottom, out[1]);
  }
  if (!points.length) return { yaw, pitch, zoom: 1, panX: 0, panY: 0 };
  const roomX = Math.max(60, width - margin.left - margin.right);
  const roomY = Math.max(60, height - margin.y * 2);
  const fit = Math.min(roomX / Math.max(1, right - left), roomY / Math.max(1, bottom - top));
  const z = clamp(fit, zoom.min, zoom.max);
  const middle = margin.left + roomX / 2;
  // Zoomed out this far the whole globe is in view, and it looks wrong anywhere but level.
  const lift = smooth((z - 1) / 0.25);
  return {
    yaw,
    pitch,
    zoom: z,
    panX: middle - width / 2 - ((left + right) / 2 - width / 2) * z,
    panY: -((top + bottom) / 2 - height / 2) * z * lift,
  };
}
