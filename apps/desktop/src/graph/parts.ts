import { clamp } from "./geometry";
import type { GraphModel, GraphNode } from "./model";
import type { GraphScene } from "./scene";

/**
 * What a picture is made of, before anyone looks at it from an angle: which lines and points are
 * drawn, where they are in the Vault's own space, how bright and how wide. Turning the view changes
 * none of it, so it is worked out once and kept while the person orbits. Both painters read it: the
 * 2D one (`paint.ts`) and the one that hands it to the graphics card (`gpu.ts`).
 */

/** Background lines that get brighter tips. Past this there are too many to tell. */
const FINE_LINES = 900;
/** Background lines drawn at all. Past this an even sample stands for the rest. */
const MAX_LINES = 2400;
/** A fan of up to this many lines gets a soft glow under it. */
const GLOW_LINES = 80;
/** A fan of more lines than this gets fainter ones, the more the fainter. */
const CALM_LINES = 700;
/** But no fainter than this. Brightness is drawn in steps (`LEVELS`), and under the first is nothing. */
const FAINTEST = 0.05;
/** Anything fainter than this is left out. */
const FAINT = 0.01;
/** A point brighter than this belongs to the lit pass, above the background. */
const LIT_POINT = 0.02;

/** Numbers per line in `points`: its start, its two control points and its end. */
export const POINT_SIZE = 12;
/** Numbers per line in `look`: the whole line's brightness, its brighter part's, width, and tone. */
export const LOOK_SIZE = 4;
/** Numbers per dot: its place, its radius at zoom 1, how visible and how lit it is. */
export const DOT_SIZE = 6;

/**
 * Which parts of a line are drawn a second time, as [from, to] along it. That reads as a gradient
 * at a fraction of the cost. A line's tone is its place in this list.
 */
export const TONES: [number, number][][] = [
  [],
  // A Relationship: brighter at both ends.
  [[0.6, 1], [0, 0.4]],
  // A member of a fan: brighter towards its tip, in two steps.
  [[0.48, 1], [0.74, 1]],
  // The focus: brighter towards the far end, whichever end of the row the focus is.
  [[0.5, 1]],
  [[0, 0.5]],
];
const PLAIN = 0;
const BOTH_ENDS = 1;
const TIP = 2;
const FAR_END = 3;
const FAR_START = 4;
/** Added to the tone of a line in the accent colour. */
export const ACCENT = 8;

/** An array that grows as it fills and keeps its room from one frame to the next. */
const room = (array: Float32Array, size: number) =>
  array.length >= size ? array : new Float32Array(Math.ceil(size * 1.25));

/** Lines of one kind, in the order they are drawn. */
export class Lines {
  count = 0;
  points: Float32Array = new Float32Array(0);
  look: Float32Array = new Float32Array(0);

  reset(most: number) {
    this.count = 0;
    this.points = room(this.points, most * POINT_SIZE);
    this.look = room(this.look, most * LOOK_SIZE);
  }

  add(scene: GraphScene, edge: number, whole: number, part: number, width: number, tone: number) {
    const { from, to } = scene.model.edges[edge];
    const { points, look } = this;
    const { pos } = scene;
    const p = this.count * POINT_SIZE;
    scene.controls(edge, bends);
    for (let i = 0; i < 3; i++) {
      points[p + i] = pos[from * 3 + i];
      points[p + 3 + i] = bends[i];
      points[p + 6 + i] = bends[3 + i];
      points[p + 9 + i] = pos[to * 3 + i];
    }
    const l = this.count * LOOK_SIZE;
    look[l] = whole;
    look[l + 1] = part;
    look[l + 2] = width;
    look[l + 3] = tone;
    this.count++;
  }
}
const bends = new Float32Array(6);

/** Plain Objects, which differ only in place, size and brightness. */
export class Dots {
  count = 0;
  node: Int32Array = new Int32Array(0);
  data: Float32Array = new Float32Array(0);

  reset(most: number) {
    this.count = 0;
    if (this.node.length < most) this.node = new Int32Array(Math.ceil(most * 1.25));
    this.data = room(this.data, most * DOT_SIZE);
  }

  add(node: number, pos: Float32Array, size: number, show: number, lit: number) {
    const { data } = this;
    const d = this.count * DOT_SIZE;
    data[d] = pos[node * 3];
    data[d + 1] = pos[node * 3 + 1];
    data[d + 2] = pos[node * 3 + 2];
    data[d + 3] = size;
    data[d + 4] = show;
    data[d + 5] = lit;
    this.node[this.count++] = node;
  }
}

/** One pass of the drawing. The background is one, and everything lit up above it another. */
class Pass {
  lines = new Lines();
  dots = new Dots();
  /** Containers, and Objects drawn larger than the rest, in the order of the snapshot. */
  marks: number[] = [];
  /** How many lines the 2D painter puts in one stroke. A few at a time, so crossings build up light. */
  share = 1;
}

/** What the brightness of a glow is multiplied by. */
export const glowLight = (dark: boolean) => (dark ? 0.05 : 0.035);

/** A point's radius at zoom 1. */
export function sizeOf(node: GraphNode, model: GraphModel): number {
  if (node.kind === "inbox") return 5.4;
  // A Collection or Canvas by what it holds, an Object by how many others point at it.
  if (node.kind !== "object") return 3.7 + Math.min(1.5, Math.sqrt(node.count) * 0.16);
  return (1.5 + Math.min(1.9, Math.sqrt(node.incoming) * 0.62)) * (model.nodes.length > 1500 ? 0.8 : 1);
}
export const zoomSize = (zoom: number) => clamp(zoom, 0.6, 3) ** 0.4;
export const depthSize = (depth: number) => 0.9 + 0.12 * clamp(depth, -1, 1);

export class Parts {
  back = new Pass();
  lit = new Pass();
  /** A wide, almost invisible line under each of a small fan (see `glowLight`). It makes them look lit. */
  glow = new Lines();
  /** Lit Relationships, which show their direction. `look` is brightness, how far along, and which
   *  of the lit lines it belongs to: a sketch that leaves the line out leaves its arrow out too. */
  arrows = new Lines();
  /** Every point that isn't a plain Object. */
  containers: number[] = [];
  /** Objects with more than one Relationship, the ones worth a name among clusters. */
  linked: number[] = [];
  /** Goes up each time the parts are worked out again. */
  version = 0;

  private model: GraphModel | null = null;
  private scene: GraphScene | null = null;
  private seen = -1;
  private dark = false;

  /** Brings the parts up to date. Free when only the angle of view has changed. */
  refresh(scene: GraphScene, dark: boolean) {
    if (scene === this.scene && scene.changed === this.seen && dark === this.dark) return;
    if (scene.model !== this.model) {
      // Fresh lists for a much smaller snapshot, or the room for the old one is never given back.
      if (this.model && scene.model.nodes.length * 4 < this.model.nodes.length) {
        this.back = new Pass();
        this.lit = new Pass();
        this.glow = new Lines();
        this.arrows = new Lines();
      }
      this.model = scene.model;
      this.containers = [];
      this.linked = [];
      scene.model.nodes.forEach((n, i) => {
        if (n.kind !== "object") this.containers.push(i);
        else if (n.linked > 1) this.linked.push(i);
      });
    }
    this.scene = scene;
    this.seen = scene.changed;
    this.dark = dark;
    this.version++;
    this.background(scene);
    this.focus(scene);
    this.points(scene);
  }

  private background(scene: GraphScene) {
    const { edges, nodes } = scene.model;
    const show = scene.edgeShow.now;
    const lit = scene.edgeLit.now;
    let count = 0;
    for (let i = 0; i < edges.length; i++) if (show[i] * (1 - lit[i]) > FAINT) count++;
    const fine = count <= FINE_LINES;
    const stride = Math.max(1, Math.ceil(count / MAX_LINES));
    const direct = scene.grouping === "relationships";
    this.back.share = fine ? 4 : 10;
    const { lines } = this.back;
    lines.reset(Math.min(count, MAX_LINES));
    let nth = 0;
    for (let i = 0; i < edges.length; i++) {
      const strength = show[i] * (1 - lit[i]);
      if (strength <= FAINT || nth++ % stride) continue;
      const level = strength * (this.dark ? 1 : 1.1);
      const width = nodes[edges[i].to].kind === "object" ? 0.9 : 1.5;
      if (edges[i].kind === "link") {
        const tone = fine && !direct ? BOTH_ENDS : PLAIN;
        lines.add(scene, i, level * (direct ? 0.42 : 0.14), level * 0.14, width, tone);
      } else if (fine) lines.add(scene, i, level * 0.2, level * 0.2, width, TIP);
      else lines.add(scene, i, level * (stride > 1 ? 0.34 : 0.26), 0, width, PLAIN);
    }
  }

  private focus(scene: GraphScene) {
    const { edges, nodes } = scene.model;
    const lit = scene.edgeLit.now;
    let count = 0;
    let links = 0;
    for (let i = 0; i < edges.length; i++) {
      if (lit[i] <= FAINT) continue;
      count++;
      if (edges[i].kind === "link") links++;
    }
    // A hundred lines share one waist: each has to be quieter for the fan to stay a gradient. Past
    // CALM_LINES they cover the whole fan several times over, and would add up to a solid shape.
    const calm = Math.min(1, (CALM_LINES / count) ** 0.8);
    const crowd = Math.max(FAINTEST, clamp(1.12 - count / 420, 0.5, 1) * calm);
    const width = count > 60 ? 1 : 1.35;
    this.lit.share = count > 400 ? 5 : count > 120 ? 2 : 1;
    const { lines } = this.lit;
    lines.reset(count);
    this.arrows.reset(links);
    this.glow.reset(count <= GLOW_LINES ? count : 0);
    if (!count) return;
    for (let i = 0; i < edges.length; i++) {
      const strength = lit[i];
      if (strength <= FAINT) continue;
      const link = edges[i].kind === "link";
      const inward = edges[i].to === scene.selected;
      const wide = link || nodes[edges[i].to].kind !== "object";
      const tone = (inward ? FAR_START : FAR_END) + (link ? ACCENT : 0);
      const light = strength * crowd;
      lines.add(scene, i, light * 0.54, light * 0.3, width + (wide ? 0.6 : 0), tone);
      if (count <= GLOW_LINES) this.glow.add(scene, i, strength, 0, 6, PLAIN);
      // Close to the end that isn't the focus.
      if (link && strength > 0.35) this.arrows.add(scene, i, strength, inward ? 0.2 : 0.8, lines.count - 1, ACCENT);
    }
  }

  private points(scene: GraphScene) {
    const { model, pos, selected, hovered, marked } = scene;
    const show = scene.nodeShow.now;
    const lit = scene.nodeLit.now;
    const n = model.nodes.length;
    for (const pass of [this.back, this.lit]) {
      pass.dots.reset(n);
      pass.marks = [];
    }
    for (let i = 0; i < n; i++) {
      if (show[i] < 0.02) continue;
      const pass = lit[i] > LIT_POINT ? this.lit : this.back;
      const node = model.nodes[i];
      if (node.kind !== "object" || i === selected || i === hovered || marked.has(i)) pass.marks.push(i);
      else pass.dots.add(i, pos, sizeOf(node, model), show[i], lit[i]);
    }
  }
}
