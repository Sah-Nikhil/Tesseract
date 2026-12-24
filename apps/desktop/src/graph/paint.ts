import {
  clamp,
  hitPoint,
  labelRect,
  mix,
  placeLabels,
  project,
  smooth,
  type HitPoint,
  type LabelBox,
  type Rect,
  type View,
} from "./geometry";
import type { GpuPainter } from "./gpu";
import type { GraphModel } from "./model";
import {
  ACCENT,
  DOT_SIZE,
  LOOK_SIZE,
  POINT_SIZE,
  Parts,
  TONES,
  depthSize,
  glowLight,
  sizeOf,
  zoomSize,
} from "./parts";
import type { GraphScene } from "./scene";

export type Rgb = [number, number, number];

/** The theme's tokens as numbers, read again whenever the theme changes. */
export type GraphTheme = {
  ground: Rgb;
  ink: Rgb;
  quiet: Rgb;
  accent: Rgb;
  onAccent: Rgb;
  dark: boolean;
  family: string;
  medium: string;
  strong: string;
};

export const rgba = (c: Rgb, a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a.toFixed(3)})`;

/** Names of a fan tried per frame. Only a few dozen ever fit. */
const FAN_NAMES = 200;
/** Marked points that get a glow. Past this many the colour alone has to do. */
const MARK_GLOWS = 60;
/** Steps of brightness that lines and plain points are grouped into. The faintest round to nothing,
 *  which is what keeps thousands of them from adding up to a haze. */
export const LEVELS = 40;
export const DOT_LEVELS = 10;
/** Lines of a lit fan drawn in a sketch. */
const SKETCH_LINES = 1200;
/** Pixels beyond the drawing in which a point still shows its edge. */
const OVERHANG = 20;

/** How far in from each side the background fades out. */
export const edgeFade = (width: number, height: number) => Math.min(56, width / 6, height / 6);

/** Brightness by depth, as [level with the middle, gain towards the front, least]. */
export type Dimming = readonly [number, number, number];
export const LINE_DIMMING: Dimming = [0.62, 0.38, 0.3];
export const DOT_DIMMING: Dimming = [0.66, 0.34, 0.3];
const dimmed = ([level, gain, least]: Dimming, depth: number) => clamp(level + gain * depth, least, 1);

const trace = (ctx: CanvasRenderingContext2D, c: ArrayLike<number>, i: number) => {
  ctx.moveTo(c[i], c[i + 1]);
  ctx.bezierCurveTo(c[i + 2], c[i + 3], c[i + 4], c[i + 5], c[i + 6], c[i + 7]);
};
const reversed = (c: ArrayLike<number>) => [c[6], c[7], c[4], c[5], c[2], c[3], c[0], c[1]];

/** The part of a curve from `t` to its end, as a curve of its own (de Casteljau). */
export function outer(c: ArrayLike<number>, t: number): number[] {
  const x01 = mix(c[0], c[2], t);
  const y01 = mix(c[1], c[3], t);
  const x12 = mix(c[2], c[4], t);
  const y12 = mix(c[3], c[5], t);
  const x23 = mix(c[4], c[6], t);
  const y23 = mix(c[5], c[7], t);
  const x012 = mix(x01, x12, t);
  const y012 = mix(y01, y12, t);
  const x123 = mix(x12, x23, t);
  const y123 = mix(y12, y23, t);
  return [mix(x012, x123, t), mix(y012, y123, t), x123, y123, x23, y23, c[6], c[7]];
}

/** Curves of one colour, width and brightness: eight numbers each. */
type Pile = { size: number; data: number[]; width: number; accent: boolean; alpha: number };

/** A container, or an Object drawn larger than the rest, where it is in this frame. */
export type Mark = {
  x: number;
  y: number;
  r: number;
  alpha: number;
  accent: boolean;
  /** Strength of the glow around it, 0 for none. */
  halo: number;
  /** An empty Collection is a ring: real, selectable, holding nothing. */
  hollow: boolean;
  /** Surfaces wear an outer ring, which tells them from Collections without colour. */
  ringed: boolean;
};

export type PaintOptions = {
  /** Draws the lines and points in place of the 2D canvas. */
  gpu?: GpuPainter | null;
  /**
   * The width of one screen pixel, to have a sketch: every line that thin, and only a sample of a
   * very large fan. Without a graphics card a wider line costs four times as much, and all ten
   * thousand of them half a second, which is no way to turn a view.
   */
  sketch?: number;
};

type Label = { text: string; width: number; strong: boolean };

/**
 * The first `count` of `pool` by score, then by rank. The rest is never put in order: a few dozen
 * names out of thousands are picked again on every frame.
 */
export function best(pool: number[], count: number, score: (i: number) => number, rank: ArrayLike<number>): number[] {
  const top: { i: number; score: number }[] = [];
  if (count < 1) return [];
  for (const i of pool) {
    const one = { i, score: score(i) };
    const beats = (other: { i: number; score: number }) =>
      one.score > other.score || (one.score === other.score && rank[i] < rank[other.i]);
    if (top.length === count && !beats(top[count - 1])) continue;
    let at = top.length;
    while (at > 0 && beats(top[at - 1])) at--;
    top.splice(at, 0, one);
    if (top.length > count) top.pop();
  }
  return top.map((one) => one.i);
}

/**
 * Draws one frame of a scene, and remembers what it drew so a pointer can be matched to it. Given a
 * `GpuPainter`, it leaves the lines and points to that and draws only the names.
 */
export class GraphPainter {
  theme: GraphTheme;
  /** The names of the last frame, which a pointer can hit like the points themselves. */
  labels: Rect[] = [];
  /** Container marks of the last frame, which names keep off. */
  private marks: Rect[] = [];

  private parts = new Parts();
  private widths = new Map<string, { text: string; width: number }>();
  /** The same answers by point, four for each. Looking one up by text means building a new key. */
  private names: (Label | undefined)[] = [];
  private labelShow = new Map<number, number>();
  private labelSide = new Map<number, number>();
  /** The snapshot those three are numbered by. */
  private model: GraphModel | null = null;
  private fanSide = 1;
  /** Each point's place in the open fan, or -1. */
  private place = new Int32Array(0);
  /** The members of the fan that are on screen, filled again on each frame. */
  private fanInView = new Int32Array(0);
  private placesOf: GraphScene["focus"] = null;
  private last = 0;

  constructor(theme: GraphTheme) {
    this.theme = theme;
  }

  setTheme(theme: GraphTheme) {
    this.theme = theme;
    this.widths.clear();
    this.names = [];
  }

  /** A refresh renumbers the points: names that are still there keep their fade and side. */
  private follow(scene: GraphScene) {
    const { model, focus } = scene;
    const old = this.model;
    if (model !== old) {
      this.model = model;
      this.names = [];
      const carry = (values: Map<number, number>) => {
        const next = new Map<number, number>();
        for (const [i, value] of values) {
          const now = old ? model.indexOf.get(old.nodes[i].key) : undefined;
          if (now !== undefined) next.set(now, value);
        }
        return next;
      };
      this.labelShow = carry(this.labelShow);
      this.labelSide = carry(this.labelSide);
    }
    if (model !== old || focus !== this.placesOf) {
      this.placesOf = focus;
      this.place = new Int32Array(model.nodes.length).fill(-1);
      focus?.fan.forEach((node, at) => (this.place[node] = at));
      this.fanInView = new Int32Array(focus?.fan.length ?? 0);
    }
  }

  private font(size: number, strong: boolean) {
    const { family, medium, strong: bold } = this.theme;
    return `${strong ? bold : medium} ${size}px ${family}`;
  }

  /** The label as drawn: cut with an ellipsis when long. Measured once. */
  private measure(ctx: CanvasRenderingContext2D, text: string, strong: boolean, limit: number): Label {
    const key = `${strong ? 1 : 0}${limit}${text}`;
    let hit = this.widths.get(key);
    if (!hit) {
      ctx.font = this.font(11, strong);
      // Long titles are cut before measuring, so a 240-character one costs no more than a short one.
      let cut = [...text.replace(/\s+/g, " ").trim()].slice(0, 60).join("");
      const whole = cut.length;
      while (cut.length > 1 && ctx.measureText(`${cut}…`).width > limit) {
        cut = cut.slice(0, Math.max(1, Math.floor(cut.length * 0.93)));
      }
      const shown = cut.length < whole || text.trim().length > 60 ? `${cut.trimEnd()}…` : cut;
      hit = { text: shown, width: ctx.measureText(shown).width };
      if (this.widths.size > 6000) this.widths.clear();
      this.widths.set(key, hit);
    }
    return { text: hit.text, width: hit.width, strong };
  }

  /** A point's name. The selected and the hovered one have more room for it (`roomy`). */
  private nameOf(ctx: CanvasRenderingContext2D, node: number, text: string, strong: boolean, roomy: boolean) {
    const at = node * 4 + (strong ? 2 : 0) + (roomy ? 1 : 0);
    return (this.names[at] ??= this.measure(ctx, text, strong, roomy ? 260 : 176));
  }

  /** Paints the scene. Returns true while labels are still fading and need another frame. */
  paint(ctx: CanvasRenderingContext2D, scene: GraphScene, now: number, { gpu, sketch }: PaintOptions = {}): boolean {
    const { width, height } = scene;
    const { parts, theme } = this;
    const dt = clamp(now - this.last, 0, 50);
    this.last = now;
    this.follow(scene);
    ctx.clearRect(0, 0, width, height);
    if (!width || !height || !scene.model.nodes.length) {
      this.labels = [];
      gpu?.clear();
      return false;
    }
    const view = scene.look();
    parts.refresh(scene, theme.dark);
    this.marks = [];
    const back = this.marksOf(scene, parts.back.marks);
    const lit = this.marksOf(scene, parts.lit.marks);
    if (gpu) gpu.paint(scene, view, parts, back, lit, theme);
    else {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      this.lines(ctx, scene, view, false, sketch);
      this.dots(ctx, scene, false);
      this.discs(ctx, back);
      this.fadeEdges(ctx, width, height);
      this.lines(ctx, scene, view, true, sketch);
      this.dots(ctx, scene, true);
      this.discs(ctx, lit);
    }
    const fading = this.text(ctx, scene, view, dt);
    ctx.globalAlpha = 1;
    return fading;
  }

  private radius(scene: GraphScene, node: number): number {
    const size = sizeOf(scene.model.nodes[node], scene.model);
    return size * zoomSize(scene.camera.zoom) * depthSize(scene.screen[node * 3 + 2]);
  }

  // --- Lines and points, when there is no `GpuPainter` ----------------------------------------------

  /** Projects one line of `points` into `curve`. Returns how deep it is, or null when off screen. */
  private curveOf(scene: GraphScene, view: View, points: Float32Array, line: number, curve: number[]): number | null {
    const at = line * POINT_SIZE;
    for (let i = 0; i < POINT_SIZE; i += 3) {
      project(view, points[at + i], points[at + i + 1], points[at + i + 2], this.seen, i);
    }
    const [x0, y0, z0, x1, y1, , x2, y2, , x3, y3, z3] = this.seen;
    if (Math.max(x0, x1, x2, x3) < 0 || Math.min(x0, x1, x2, x3) > scene.width) return null;
    if (Math.max(y0, y1, y2, y3) < 0 || Math.min(y0, y1, y2, y3) > scene.height) return null;
    curve[0] = x0;
    curve[1] = y0;
    curve[2] = x1;
    curve[3] = y1;
    curve[4] = x2;
    curve[5] = y2;
    curve[6] = x3;
    curve[7] = y3;
    return (z0 + z3) / 2;
  }
  private seen = new Float32Array(POINT_SIZE);

  /**
   * Draws the lines of one pass. Strokes of one brightness share a path, a few lines at a time so
   * that crossings still build up light.
   */
  private lines(ctx: CanvasRenderingContext2D, scene: GraphScene, view: View, lit: boolean, sketch = Infinity) {
    const { parts } = this;
    const { lines, share } = lit ? parts.lit : parts.back;
    if (!lines.count) return;
    const { ink, accent, dark } = this.theme;
    const curve: number[] = [];

    if (lit && parts.glow.count) {
      const { points, look, count } = parts.glow;
      ctx.lineWidth = look[2];
      ctx.strokeStyle = rgba(ink, glowLight(dark));
      for (let i = 0; i < count; i++) {
        if (this.curveOf(scene, view, points, i, curve) === null) continue;
        ctx.globalAlpha = look[i * LOOK_SIZE];
        ctx.beginPath();
        trace(ctx, curve, 0);
        ctx.stroke();
      }
    }

    const piles = new Map<number, Pile>();
    const put = (accented: boolean, width: number, alpha: number, c: ArrayLike<number>) => {
      const level = Math.min(LEVELS, Math.round(alpha * LEVELS));
      if (!level) return;
      // One pass has lines of two widths, a thin one and one 0.6 wider.
      const key = level * 4 + (accented ? 2 : 0) + (width > 1.4 ? 1 : 0);
      let pile = piles.get(key);
      if (!pile) piles.set(key, (pile = { size: 0, data: [], width, accent: accented, alpha: level / LEVELS }));
      for (let i = 0; i < 8; i++) pile.data[pile.size++] = c[i];
    };
    const { points, look, count } = lines;
    const stride = lit && sketch < Infinity ? Math.ceil(count / SKETCH_LINES) : 1;
    for (let i = 0; i < count; i += stride) {
      const depth = this.curveOf(scene, view, points, i, curve);
      if (depth === null) continue;
      const near = lit ? 1 : dimmed(LINE_DIMMING, depth);
      const l = i * LOOK_SIZE;
      const accented = look[l + 3] >= ACCENT;
      put(accented, look[l + 2], look[l] * near, curve);
      for (const [from, to] of TONES[look[l + 3] % ACCENT]) {
        put(accented, look[l + 2], look[l + 1] * near, from ? outer(curve, from) : outer(reversed(curve), 1 - to));
      }
    }
    for (const { size, data, width, accent: accented, alpha } of piles.values()) {
      ctx.strokeStyle = rgba(accented ? accent : ink, 1);
      ctx.lineWidth = Math.min(width, sketch);
      // Thinner than it should be, so brighter by as much.
      ctx.globalAlpha = Math.min(1, alpha * Math.max(1, width / sketch));
      for (let i = 0; i < size; i += 8 * share) {
        ctx.beginPath();
        for (let k = i; k < Math.min(size, i + 8 * share); k += 8) trace(ctx, data, k);
        ctx.stroke();
      }
    }

    if (!lit) return;
    for (let i = 0; i < parts.arrows.count; i++) {
      if (parts.arrows.look[i * LOOK_SIZE + 2] % stride) continue;
      if (this.curveOf(scene, view, parts.arrows.points, i, curve) === null) continue;
      this.arrow(ctx, curve, parts.arrows.look[i * LOOK_SIZE + 1], parts.arrows.look[i * LOOK_SIZE]);
    }
  }

  /** The direction of a Relationship, drawn `t` of the way along it. */
  private arrow(ctx: CanvasRenderingContext2D, c: number[], t: number, alpha: number) {
    const s = 1 - t;
    const [x0, y0, x1, y1, x2, y2, x3, y3] = c;
    const x = s * s * s * x0 + 3 * s * s * t * x1 + 3 * s * t * t * x2 + t * t * t * x3;
    const y = s * s * s * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t * t * t * y3;
    const dx = s * s * (x1 - x0) + 2 * s * t * (x2 - x1) + t * t * (x3 - x2);
    const dy = s * s * (y1 - y0) + 2 * s * t * (y2 - y1) + t * t * (y3 - y2);
    const turn = Math.atan2(dy, dx);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = rgba(this.theme.accent, 1);
    ctx.beginPath();
    ctx.moveTo(5, 0);
    ctx.lineTo(-3.5, 3.6);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-3.5, -3.6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /** Plain Objects. They share a fill per brightness, so ten thousand of them stay cheap. */
  private dots(ctx: CanvasRenderingContext2D, scene: GraphScene, lit: boolean) {
    const { screen, width, height } = scene;
    const { node, data, count } = (lit ? this.parts.lit : this.parts.back).dots;
    const zoom = zoomSize(scene.camera.zoom);
    const levels: number[][] = Array.from({ length: DOT_LEVELS + 1 }, () => []);
    for (let k = 0; k < count; k++) {
      const i = node[k];
      const x = screen[i * 3];
      const y = screen[i * 3 + 1];
      if (x < -OVERHANG || y < -OVERHANG || x > width + OVERHANG || y > height + OVERHANG) continue;
      const near = dimmed(DOT_DIMMING, screen[i * 3 + 2]);
      const [show, bright] = [data[k * DOT_SIZE + 4], data[k * DOT_SIZE + 5]];
      levels[Math.round(show * mix(near * 0.86, 1, bright) * DOT_LEVELS)].push(k);
    }
    ctx.fillStyle = rgba(this.theme.ink, 1);
    // Among thousands, a two-pixel square passes for a dot and fills far faster than an arc.
    const squares = scene.model.nodes.length > 2500;
    levels.forEach((list, level) => {
      if (!level || !list.length) return;
      ctx.globalAlpha = level / DOT_LEVELS;
      ctx.beginPath();
      for (const k of list) {
        const [x, y, depth] = [screen[node[k] * 3], screen[node[k] * 3 + 1], screen[node[k] * 3 + 2]];
        const r = data[k * DOT_SIZE + 3] * zoom * depthSize(depth);
        if (squares && r < 1.5) {
          ctx.rect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76);
          continue;
        }
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    });
  }

  /** Places the larger points of one pass, back to front, and keeps names off the containers. */
  private marksOf(scene: GraphScene, nodes: number[]): Mark[] {
    const { model, screen, nodeShow, nodeLit, width, height, selected, hovered, marked } = scene;
    const inView = nodes.filter((i) => {
      const [x, y] = [screen[i * 3], screen[i * 3 + 1]];
      return x >= -OVERHANG && y >= -OVERHANG && x <= width + OVERHANG && y <= height + OVERHANG;
    });
    inView.sort((a, b) => screen[a * 3 + 2] - screen[b * 3 + 2]);
    return inView.map((i) => {
      const { kind, count } = model.nodes[i];
      const [x, y, depth] = [screen[i * 3], screen[i * 3 + 1], screen[i * 3 + 2]];
      const chosen = i === selected || marked.has(i);
      const r = this.radius(scene, i) + (chosen ? 1.4 : i === hovered ? 0.9 : 0);
      if (nodeShow.now[i] > 0.5 && kind !== "object") {
        this.marks.push({ id: i, left: x - r, right: x + r, top: y - r, bottom: y + r });
      }
      const glows = i === selected || i === hovered || (chosen && marked.size <= MARK_GLOWS);
      return {
        x,
        y,
        r,
        alpha: nodeShow.now[i] * mix(clamp(0.8 + 0.2 * depth, 0.55, 1), 1, nodeLit.now[i]),
        accent: chosen,
        halo: glows ? (chosen ? 0.34 : 0.2) : 0,
        hollow: kind === "collection" && count === 0,
        ringed: kind === "canvas" || kind === "inbox",
      };
    });
  }

  private discs(ctx: CanvasRenderingContext2D, marks: Mark[]) {
    const { ink, ground, accent } = this.theme;
    for (const { x, y, r, alpha, accent: accented, halo: glow, hollow, ringed } of marks) {
      ctx.globalAlpha = alpha;
      const colour = accented ? accent : ink;
      const disc = (radius: number) => {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      };
      if (glow) {
        const halo = ctx.createRadialGradient(x, y, r * 0.6, x, y, r * 4.2);
        halo.addColorStop(0, rgba(colour, glow));
        halo.addColorStop(1, rgba(colour, 0));
        ctx.fillStyle = halo;
        disc(r * 4.2);
        ctx.fill();
      }
      // Solid discs hide the lines that end in them.
      disc(r + 1.2);
      ctx.fillStyle = rgba(ground, 1);
      ctx.fill();
      disc(r);
      if (hollow) {
        ctx.strokeStyle = rgba(colour, 0.9);
        ctx.lineWidth = 1.2;
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = rgba(colour, 1);
      ctx.fill();
      if (ringed) {
        disc(r + 2.7);
        ctx.strokeStyle = rgba(colour, 0.5);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

  /** Lets the background dissolve at the sides instead of being cut off by the panel. */
  private fadeEdges(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-out";
    const fade = edgeFade(width, height);
    const strip = (x0: number, y0: number, x1: number, y1: number, box: [number, number, number, number]) => {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, "rgba(0, 0, 0, 1)");
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(...box);
    };
    strip(0, 0, fade, 0, [0, 0, fade, height]);
    strip(width, 0, width - fade, 0, [width - fade, 0, fade, height]);
    strip(0, 0, 0, fade, [0, 0, width, fade]);
    strip(0, height, 0, height - fade, [0, height - fade, width, fade]);
    ctx.restore();
  }

  // --- Names ----------------------------------------------------------------------------------------

  /** Which names to try, most important first. */
  private candidates(scene: GraphScene): number[] {
    const { model, focus, selected, hovered, marked, screen, nodeShow, width, height } = scene;
    const shown = (i: number) => (this.labelShow.get(i) ?? 0) > 0.5;
    const first = [selected, hovered].filter((i) => i !== -1);
    const seen = new Set(first);
    const add = (list: number[]) => {
      for (const i of list) {
        if (seen.has(i)) continue;
        seen.add(i);
        first.push(i);
      }
    };
    const inView = (i: number) =>
      screen[i * 3] > 0 && screen[i * 3] < width && screen[i * 3 + 1] > 0 && screen[i * 3 + 1] < height;

    // What was just added is what the person is looking for.
    if (marked.size) add([...marked].filter(inView).slice(0, FAN_NAMES));
    // Names next to a hovered point, when there are few enough to read.
    if (hovered !== -1 && hovered !== selected && model.edgesOf[hovered].length <= 40) {
      add(
        model.edgesOf[hovered]
          .filter((e) => scene.edgeLit.goal[e] > 0)
          .map((e) => (model.edges[e].from === hovered ? model.edges[e].to : model.edges[e].from))
          .filter(inView),
      );
    }
    if (focus) {
      add(focus.places);
      const { place, fanInView } = this;
      let count = 0;
      for (const i of focus.fan) if (inView(i)) fanInView[count++] = i;
      // What was readable a frame ago stays readable, so names don't flicker as the fan turns.
      const held = [...this.labelShow.keys()].filter((i) => place[i] !== -1 && shown(i) && inView(i));
      add(held.sort((a, b) => place[a] - place[b]));
      const stride = Math.max(1, count / FAN_NAMES);
      add(Array.from({ length: Math.min(count, FAN_NAMES) }, (_, i) => fanInView[Math.floor(i * stride)]));
      return first;
    }
    const zoom = scene.camera.zoom;
    const linked = scene.grouping === "relationships";
    const pool: number[] = [];
    const consider = (i: number) => {
      if (nodeShow.now[i] >= 0.3 && inView(i)) pool.push(i);
    };
    if (zoom > 1.7) for (let i = 0; i < model.nodes.length; i++) consider(i);
    else {
      this.parts.containers.forEach(consider);
      if (linked) this.parts.linked.forEach(consider);
    }
    const score = (i: number) => {
      const n = model.nodes[i];
      const container = n.kind === "object" ? 0 : linked ? 2 : 1000 + Math.min(500, n.count);
      return container + n.incoming * 3 + n.linked + screen[i * 3 + 2] * 2 + (shown(i) ? 8 : 0);
    };
    const room = Math.round((linked ? 16 : 26) * Math.max(1, zoom) ** 1.6);
    add(best(pool, Math.min(140, room), score, model.rank));
    return first;
  }

  private text(ctx: CanvasRenderingContext2D, scene: GraphScene, view: View, dt: number): boolean {
    const { model, screen, selected, hovered, focus, width, height, nodeShow } = scene;
    const { ink, quiet, ground, accent, onAccent } = this.theme;

    // A fan's names sit outside its arc. Edge-on there is no outside, so keep the last answer.
    let facing = 0;
    if (focus) {
      facing = Math.cos(focus.azimuth) * view.cosYaw + Math.sin(focus.azimuth) * view.sinYaw;
      if (Math.abs(facing) > 0.1) this.fanSide = Math.sign(facing);
    }
    const inFan = (i: number) => this.place[i] !== -1;
    const wanted = this.candidates(scene);
    const labels = new Map<number, Label>();
    const boxFor = (i: number): LabelBox => {
      const node = model.nodes[i];
      const strong = i === selected || i === hovered || (node.kind !== "object" && !inFan(i));
      const label = this.nameOf(ctx, i, node.label, strong, i === selected || i === hovered);
      labels.set(i, label);
      const x = screen[i * 3];
      const r = this.radius(scene, i);
      let side: number;
      if (i === selected) side = 1;
      else if (inFan(i)) side = this.fanSide;
      else {
        // Outwards from the middle, changing over only once it is clearly on the other side.
        side = this.labelSide.get(i) ?? (x < view.x ? -1 : 1);
        if (Math.abs(x - view.x) > 14) side = x < view.x ? -1 : 1;
      }
      const pill = i === selected ? 14 : 0;
      if (i === selected || i === hovered) {
        const gap = r + 7;
        if (side > 0 && x + gap + label.width + pill > width - 6) side = -1;
        else if (side < 0 && x - gap - label.width - pill < 6) side = 1;
      }
      this.labelSide.set(i, side);
      const ringed = node.kind === "canvas" || node.kind === "inbox";
      // From the point's middle to its name, in the drawing's own units.
      const apart = r + (ringed || i === selected ? 8 : 5.5);
      return {
        id: i,
        x,
        y: screen[i * 3 + 1],
        gap: apart,
        width: label.width + pill,
        height: i === selected ? 18 : 13,
        side,
      };
    };
    const boxes = wanted.map(boxFor);

    const always = (b: LabelBox) => b.id === selected || b.id === hovered;
    const forced = boxes.filter(always).map(labelRect);
    this.labels = [
      ...forced,
      ...placeLabels(boxes.filter((b) => !always(b)), width, height, [...this.marks, ...forced]),
    ];
    const rects = new Map(this.labels.map((r) => [r.id, r]));

    let fading = false;
    const k = scene.reduced ? 1 : 1 - Math.exp(-dt / 55);
    for (const i of rects.keys()) if (!this.labelShow.has(i)) this.labelShow.set(i, 0);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const edgeOn = focus ? mix(0.78, 1, smooth(Math.abs(facing) / 0.4)) : 1;
    const halo = rgba(ground, 0.85);
    const [loud, soft] = [rgba(ink, 1), rgba(quiet, 1)];
    // Drawn from least to most important, so the selection is never covered.
    for (const [i, was] of [...this.labelShow].sort(([a], [b]) => Number(a === selected) - Number(b === selected) || Number(a === hovered) - Number(b === hovered))) {
      const goal = rects.has(i) ? 1 : 0;
      let alpha = was + (goal - was) * k;
      if (Math.abs(goal - alpha) < 0.03) alpha = goal;
      else fading = true;
      if (alpha === 0 && goal === 0) {
        this.labelShow.delete(i);
        this.labelSide.delete(i);
        continue;
      }
      this.labelShow.set(i, alpha);
      const rect = rects.get(i) ?? labelRect(boxFor(i));
      const label = labels.get(i)!;
      const y = (rect.top + rect.bottom) / 2 + 0.5;
      ctx.font = this.font(11, label.strong);
      if (i === selected) {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = rgba(accent, 1);
        ctx.beginPath();
        ctx.roundRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, 9);
        ctx.fill();
        ctx.fillStyle = rgba(onAccent, 1);
        ctx.fillText(label.text, rect.left + 7, y);
        continue;
      }
      const container = model.nodes[i].kind !== "object";
      const bright = i === hovered || inFan(i) || container || scene.nodeLit.now[i] > 0.5;
      ctx.globalAlpha =
        alpha * Math.max(nodeShow.now[i], i === hovered ? 1 : 0) * (inFan(i) && i !== hovered ? edgeOn : 1);
      // A ground-coloured edge keeps names legible over the lines behind them.
      ctx.strokeStyle = halo;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeText(label.text, rect.left, y);
      ctx.fillStyle = bright ? loud : soft;
      ctx.fillText(label.text, rect.left, y);
    }
    return fading;
  }

  /** The node under the pointer in the last frame: a point, then a name, then a near miss. */
  hit(scene: GraphScene, x: number, y: number): number {
    const { screen, nodeShow } = scene;
    const points: HitPoint[] = [];
    for (let i = 0; i < scene.model.nodes.length; i++) {
      const dx = screen[i * 3] - x;
      const dy = screen[i * 3 + 1] - y;
      if (nodeShow.now[i] <= 0.15 || dx * dx + dy * dy > 900) continue;
      points.push({
        id: i,
        x: screen[i * 3],
        y: screen[i * 3 + 1],
        depth: screen[i * 3 + 2],
        radius: this.radius(scene, i),
      });
    }
    const exact = hitPoint(points, x, y, 3);
    if (exact !== -1) return exact;
    const name = this.labels.find((r) => x >= r.left - 3 && x <= r.right + 3 && y >= r.top && y <= r.bottom);
    return name?.id ?? hitPoint(points, x, y, 9);
  }
}
