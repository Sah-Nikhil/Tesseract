import type { VaultGraph } from "../lib/api";
import { initialCamera, type GraphAction, type GraphCamera, type GraphGrouping } from "./contract";
import {
  MAX_PITCH,
  MAX_ZOOM,
  MIN_ZOOM,
  clamp,
  easeOut,
  fanControls,
  framePoints,
  linkControls,
  mix,
  nearestTurn,
  project,
  projectAll,
  viewOf,
  type Vec3,
  type View,
} from "./geometry";
import { focusLayout, globeLayout, linkedLayout, type FocusLayout, type HomeLayout } from "./layout";
import { indexGraph, type GraphModel } from "./model";
import { linkSignature, settleLinks, type Settled } from "./settle";

const FLIGHT_MS = 440;
/** Radians per millisecond: one turn every three minutes. */
const DRIFT = (Math.PI * 2) / 180_000;
const QUIET_MS = 5000;
/** The first turn starts sooner: nobody has touched anything yet. */
const FIRST_QUIET_MS = 1400;
/** The angle a fan is shown at: turned a little towards the reader, so its depth is visible. */
const FAN_TURN = 0.3;
const FOCUS_PITCH = 0.12;
/** The Vault's own centre. */
const MIDDLE: Vec3 = [0, 0, 0];
/** How quickly a flung view slows down. */
const SPIN_MS = 210;

type Flight = { start: number; ms: number; from: GraphCamera; to: GraphCamera };

/** The last arrangement of linked Objects, kept so that leaving Graph and coming back is instant. */
let lastSettled: { signature: string; places: Settled } | null = null;

const copyCamera = (c: GraphCamera): GraphCamera => ({
  yaw: c.yaw,
  pitch: c.pitch,
  zoom: c.zoom,
  panX: c.panX,
  panY: c.panY,
});

/** One eased value per node or edge, moving towards a target that can change at any time. */
class Levels {
  now: Float32Array;
  goal: Float32Array;
  constructor(size: number) {
    this.now = new Float32Array(size);
    this.goal = new Float32Array(size);
  }
  /** Returns whether anything is still moving. */
  ease(k: number): boolean {
    let moving = false;
    for (let i = 0; i < this.now.length; i++) {
      const gap = this.goal[i] - this.now[i];
      if (gap === 0) continue;
      if (Math.abs(gap) < 0.004) this.now[i] = this.goal[i];
      else {
        this.now[i] += gap * k;
        moving = true;
      }
    }
    return moving;
  }
}

/**
 * Everything about the drawing except the drawing: positions, camera, emphasis and time. It has no
 * DOM and no clock of its own, so a test can fly it frame by frame.
 *
 * Every change of target starts from what is on screen now, so nothing waits for a flight to end.
 */
export class GraphScene {
  model: GraphModel = indexGraph({ inboxId: null, objects: [], collections: [], relationships: [] });
  camera: GraphCamera;
  width = 0;
  height = 0;

  pos: Float32Array = new Float32Array(0);
  /** Screen x, y and depth per node, for the last frame. */
  screen: Float32Array = new Float32Array(0);
  nodeShow = new Levels(0);
  nodeLit = new Levels(0);
  edgeShow = new Levels(0);
  edgeLit = new Levels(0);
  /** How far each edge has folded into the fan of its `from` end and of its `to` end. */
  bendFrom = new Levels(0);
  bendTo = new Levels(0);

  /**
   * Goes up whenever the drawing changes in any way but the angle, zoom and pan it is seen from:
   * places, emphasis or the snapshot itself. What a painter works out from those stays good until
   * then, which is every frame of an orbit.
   */
  changed = 0;

  selected = -1;
  hovered = -1;
  /** Points lit up together without a fan: several things that were just added. */
  marked = new Set<number>();
  focus: FocusLayout | null = null;
  grouping: GraphGrouping = "overview";

  autoRotate = false;
  paused = false;
  /** False while the window is hidden or another app is in front. */
  awake = true;
  reduced = false;
  holding = false;

  private graph: VaultGraph | null = null;
  private home: HomeLayout = globeLayout(this.model, "overview");
  private from: Float32Array = new Float32Array(0);
  private to: Float32Array = new Float32Array(0);
  private travel: { start: number; ms: number } | null = null;
  private centre: Vec3 = [0, 0, 0];
  private centreFrom: Vec3 = [0, 0, 0];
  private centreTo: Vec3 = [0, 0, 0];
  private direct = 0;
  private directFrom = 0;
  private directTo = 0;
  private flight: Flight | null = null;
  private zoomGoal: { zoom: number; panX: number; panY: number } | null = null;
  private spin = { yaw: 0, pitch: 0 };
  private drift = 0;
  private quietUntil = 0;
  private clock = -1;
  private settling = false;
  private posed = false;
  /** The person has moved the view since the last focus or fit, so a resize must leave it alone. */
  private steered = false;
  private beforeFocus: GraphCamera | null = null;
  private job: Generator<void, Settled> | null = null;
  private jobSignature = "";
  private wantedKey: string | null = null;
  private hoveredKey: string | null = null;
  private markedKeys: readonly string[] = [];
  /** The spot the view turns about, held from the start of an orbit until the view moves on. */
  private pivot: Vec3 | null = null;
  private sweep = 1;
  private scratch: Float32Array = new Float32Array(6);

  constructor(camera: GraphCamera) {
    this.camera = copyCamera(camera);
  }

  // --- What to show -----------------------------------------------------------------------------

  setGraph(graph: VaultGraph, grouping: GraphGrouping, now: number) {
    if (graph === this.graph && grouping === this.grouping) return;
    // A refresh behind the person's back must not take the view away from where they put it.
    const refly = grouping !== this.grouping || !this.steered;
    if (graph !== this.graph) this.adopt(indexGraph(graph));
    const before = this.grouping;
    this.graph = graph;
    this.grouping = grouping;
    this.job = null;
    if (grouping === "relationships") {
      const signature = linkSignature(this.model);
      if (lastSettled?.signature === signature) this.home = linkedLayout(this.model, lastSettled.places);
      else {
        this.job = settleLinks(this.model, lastSettled?.places);
        this.jobSignature = signature;
        // A small Vault settles before the first frame. A larger one carries on between frames.
        if (!this.work(30, now, true)) {
          // Until then, show the arrangement that was there. It has to be laid out again for this
          // snapshot: the old one is numbered by the old snapshot's points and lines.
          this.home =
            before === "relationships" && lastSettled
              ? linkedLayout(this.model, lastSettled.places)
              : globeLayout(this.model, before);
        }
      }
    } else this.home = globeLayout(this.model, grouping);
    this.aim(now, refly);
  }

  setSelected(key: string | null, now: number) {
    this.wantedKey = key;
    const next = key === null ? -1 : (this.model.indexOf.get(key) ?? -1);
    if (next === this.selected) return;
    if (this.selected === -1 && this.posed) this.beforeFocus = copyCamera(this.flight?.to ?? this.camera);
    this.selected = next;
    this.aim(now, true);
  }

  setHovered(key: string | null) {
    this.hoveredKey = key;
    const next = key === null ? -1 : (this.model.indexOf.get(key) ?? -1);
    if (next === this.hovered) return;
    this.hovered = next;
    this.drift = 0;
    this.emphasise();
  }

  setMarked(keys: readonly string[]) {
    if (!keys.length && !this.markedKeys.length) return;
    this.markedKeys = keys;
    this.marked = this.find(keys);
    this.emphasise();
  }

  private find(keys: readonly string[]): Set<number> {
    const { indexOf } = this.model;
    return new Set(keys.flatMap((key) => indexOf.get(key) ?? []));
  }

  resize(width: number, height: number, now: number) {
    if (width === this.width && height === this.height) return;
    const [oldWidth, oldHeight] = [this.width, this.height];
    this.width = width;
    this.height = height;
    if (!width || !height) return;
    if (!this.posed) {
      this.posed = true;
      this.quietUntil = now + FIRST_QUIET_MS;
      // Opened on an Object ("Show in Graph"): arrive at it. Coming back: keep the saved pose.
      const c = this.camera;
      const i = initialCamera;
      const untouched =
        c.yaw === i.yaw && c.pitch === i.pitch && c.zoom === i.zoom && c.panX === i.panX && c.panY === i.panY;
      if (this.selected !== -1 && untouched) this.camera = this.focusPose();
      else this.steered = !untouched;
      return;
    }
    if (oldWidth && oldHeight) {
      const scale = Math.min(width / oldWidth, height / oldHeight);
      for (const c of [this.camera, this.flight?.from, this.flight?.to, this.zoomGoal, this.beforeFocus]) {
        if (!c) continue;
        c.panX *= scale;
        c.panY *= scale;
      }
    }
    if (this.selected !== -1 && !this.steered) {
      const pose = this.focusPose();
      if (this.flight) this.flight.to = pose;
      else this.camera = pose;
    }
  }

  /** Carries positions and emphasis over to a new snapshot, by key. */
  private adopt(model: GraphModel) {
    const old = this.model;
    const n = model.nodes.length;
    const pos = new Float32Array(n * 3).fill(NaN);
    const nodeShow = new Levels(n);
    const nodeLit = new Levels(n);
    model.nodes.forEach((node, i) => {
      const was = old.indexOf.get(node.key);
      if (was === undefined) return;
      pos.set(this.pos.subarray(was * 3, was * 3 + 3), i * 3);
      nodeShow.now[i] = this.nodeShow.now[was];
      nodeLit.now[i] = this.nodeLit.now[was];
    });
    const edgeAt = new Map(old.edges.map((e, i) => [e.key, i]));
    const carried = (levels: Levels) => {
      const next = new Levels(model.edges.length);
      model.edges.forEach((e, i) => {
        const was = edgeAt.get(e.key);
        if (was !== undefined) next.now[i] = levels.now[was];
      });
      return next;
    };
    this.edgeShow = carried(this.edgeShow);
    this.edgeLit = carried(this.edgeLit);
    this.bendFrom = carried(this.bendFrom);
    this.bendTo = carried(this.bendTo);
    this.nodeShow = nodeShow;
    this.nodeLit = nodeLit;
    this.pos = pos;
    this.screen = new Float32Array(n * 3);
    this.model = model;
    this.changed++;
    this.selected = this.wantedKey === null ? -1 : (model.indexOf.get(this.wantedKey) ?? -1);
    this.hovered = this.hoveredKey === null ? -1 : (model.indexOf.get(this.hoveredKey) ?? -1);
    this.marked = this.find(this.markedKeys);
  }

  /** Points everything at the current selection and grouping, starting from what is on screen. */
  private aim(now: number, refly: boolean) {
    this.changed++;
    const { home } = this.home;
    const local = this.grouping === "relationships";
    this.focus =
      this.selected === -1 ? null : focusLayout(this.model, home, this.selected, local);
    if (this.focus) this.sweep = this.focus.sweep;
    this.pivot = null;
    const target = this.focus?.target ?? home;
    for (let i = 0; i < this.pos.length; i++) if (Number.isNaN(this.pos[i])) this.pos[i] = target[i];
    this.from = this.pos.slice();
    this.to = target;
    this.centreFrom = [...this.centre];
    this.centreTo = this.focus ? this.focus.centre : local ? this.centre : [0, 0, 0];
    this.directFrom = this.direct;
    this.directTo = local ? 1 : 0;
    this.drift = 0;
    this.emphasise();

    let ms = FLIGHT_MS;
    if (this.posed && this.focus && refly) {
      ms = this.fly(this.focusPose(), now);
      this.steered = false;
    } else if (this.posed && !this.focus && this.beforeFocus) {
      ms = this.fly(this.beforeFocus, now);
      this.beforeFocus = null;
      this.steered = false;
    }
    if (this.posed) this.quietUntil = Math.max(this.quietUntil, now + QUIET_MS);
    this.travel = { start: now, ms };
    // Nothing has been drawn yet, so there is nothing to move away from.
    if (!this.posed || this.reduced) this.land();
  }

  /** Ends every movement at its destination. */
  private land() {
    this.changed++;
    this.travel = null;
    this.pos.set(this.to);
    this.centre = [...this.centreTo];
    this.direct = this.directTo;
    for (const l of this.levels()) l.now.set(l.goal);
    this.settling = false;
    if (this.flight) {
      this.camera = this.flight.to;
      this.flight = null;
    }
  }

  private levels() {
    return [this.nodeShow, this.nodeLit, this.edgeShow, this.edgeLit, this.bendFrom, this.bendTo];
  }

  /** Decides how visible everything should be for the current focus and hover. */
  private emphasise() {
    const { model, selected, hovered, marked } = this;
    const { rest, hidden } = this.home;
    const focused = selected !== -1;
    const quiet = focused ? 0.34 : marked.size ? 0.5 : hovered !== -1 ? 0.62 : 1;
    // One flag per point rather than a Set: this runs on every hover, over every line of the Vault.
    const near = new Uint8Array(model.nodes.length);
    const moved = new Uint8Array(model.nodes.length);
    for (const i of marked) near[i] = 1;
    if (this.focus) {
      near[selected] = 1;
      for (const i of this.focus.places) near[i] = 1;
      for (const i of this.focus.fan) near[i] = moved[i] = 1;
    }
    for (let i = 0; i < model.nodes.length; i++) {
      this.nodeShow.goal[i] = near[i] || i === hovered ? 1 : hidden[i] ? 0 : quiet;
      this.nodeLit.goal[i] = near[i] || i === hovered ? 1 : 0;
    }
    model.edges.forEach((edge, i) => {
      const together = near[edge.from] === 1 && near[edge.to] === 1;
      const atFocus = (edge.from === selected || edge.to === selected) && together;
      const atHover = hovered !== -1 && (edge.from === hovered || edge.to === hovered);
      // A point that has left for the fan would drag its usual guide across the view.
      const stretched = focused && (moved[edge.from] === 1 || moved[edge.to] === 1);
      this.edgeShow.goal[i] = stretched ? 0 : rest[i] * quiet;
      // With a fan open, a hovered name shows only what ties it to the rest of that fan.
      const relevant = focused ? together : rest[i] > 0;
      const lit = atFocus ? 1 : atHover && relevant ? (focused ? 0.5 : 0.85) : 0;
      this.edgeLit.goal[i] = lit;
      this.bendFrom.goal[i] = edge.from === selected && moved[edge.to] ? 1 : 0;
      this.bendTo.goal[i] = edge.to === selected && moved[edge.from] ? 1 : 0;
      if (atHover && lit > 0) {
        for (const end of [edge.from, edge.to]) {
          this.nodeLit.goal[end] = 1;
          this.nodeShow.goal[end] = Math.max(this.nodeShow.goal[end], 0.95);
        }
      }
    });
    this.settling = true;
    this.changed++;
    if (this.reduced) {
      for (const l of this.levels()) l.now.set(l.goal);
    }
  }

  // --- Moving the view --------------------------------------------------------------------------

  /** The pose that opens the focused fan, wherever the view is now. */
  private focusPose(): GraphCamera {
    const { focus, selected, width, height } = this;
    const here = this.camera;
    if (!focus) return copyCamera(initialCamera);
    const at = (i: number): Vec3 => [focus.target[i * 3], focus.target[i * 3 + 1], focus.target[i * 3 + 2]];
    const yaw = nearestTurn(here.yaw, focus.azimuth - FAN_TURN);
    const local = this.grouping === "relationships";
    const points = [at(selected), ...focus.fan.map(at), ...(local ? [] : focus.places.map(at))];
    // Alone on screen, a point would be framed as if it were everything there is.
    if (focus.fan.length < 2) points.push([0, 0, 0]);
    return framePoints(
      points,
      yaw,
      FOCUS_PITCH,
      width,
      height,
      this.margins(),
      { min: 0.85, max: local ? 2.2 : 1.75 },
    );
  }

  private fly(to: GraphCamera, now: number): number {
    this.spin = { yaw: 0, pitch: 0 };
    this.zoomGoal = null;
    const target = { ...copyCamera(to), yaw: nearestTurn(this.camera.yaw, to.yaw) };
    // Half a turn takes a little longer than a nudge, or it reads as a cut.
    const ms = FLIGHT_MS + (Math.abs(target.yaw - this.camera.yaw) / Math.PI) * 220;
    if (this.reduced) {
      this.camera = target;
      this.flight = null;
      return 0;
    }
    this.flight = { start: now, ms, from: copyCamera(this.camera), to: target };
    return ms;
  }

  /** Anything the person does by hand: stop flying, and stay still for a while afterwards. */
  private steer(now: number) {
    this.flight = null;
    this.spin = { yaw: 0, pitch: 0 };
    this.steered = true;
    this.touch(now);
  }

  /** Stops the slow turn and starts the quiet period again. */
  touch(now: number) {
    this.drift = 0;
    this.quietUntil = now + QUIET_MS;
  }

  /** Lets the slow turn start at once, for the play button. */
  play(now: number) {
    this.quietUntil = Math.min(this.quietUntil, now);
  }

  /**
   * Turns a pose about what the person is looking at: the open fan, or the middle of the view.
   * Turning about the Vault's own centre would swing a zoomed-in fan off the screen.
   */
  private turn(camera: GraphCamera, yaw: number, pitch: number) {
    const { focus, width, height } = this;
    const before = viewOf(camera, width, height);
    if (!this.pivot) {
      if (focus) this.pivot = focus.pivot;
      else {
        const across = -camera.panX / before.scale;
        const up = camera.panY / before.scale;
        // The point behind the middle of the drawing, level with the Vault's centre.
        const back = up * before.sinPitch;
        this.pivot = [
          across * before.cosYaw + back * before.sinYaw,
          up * before.cosPitch,
          across * before.sinYaw - back * before.cosYaw,
        ];
      }
    }
    const [x, y, z] = this.pivot;
    const s = this.scratch;
    project(before, x, y, z, s, 0);
    camera.yaw += yaw;
    camera.pitch = clamp(camera.pitch + pitch, -MAX_PITCH, MAX_PITCH);
    const after = viewOf(camera, width, height);
    project(after, x, y, z, s, 3);
    camera.panX += s[0] - s[3];
    camera.panY += s[1] - s[4];
    if (focus) {
      // Names are on the open side of the fan, so the room kept for them changes sides with it.
      const facing = (v: View) => Math.cos(focus.azimuth) * v.cosYaw + Math.sin(focus.azimuth) * v.sinYaw;
      const { left, right } = this.margins();
      camera.panX -= ((facing(after) - facing(before)) * (right - left)) / 2;
    }
  }

  private margins() {
    return {
      left: Math.min(90, this.width * 0.12),
      right: Math.min(210, this.width * 0.26),
      y: Math.min(64, this.height * 0.1),
    };
  }

  orbit(dx: number, dy: number, now: number) {
    this.steer(now);
    this.zoomGoal = null;
    this.turn(this.camera, dx * 0.0055, dy * 0.0045);
  }

  /** Lets go of an orbit at this speed, in pixels per millisecond. */
  fling(vx: number, vy: number, now: number) {
    if (this.reduced || Math.hypot(vx, vy) < 0.06) return;
    this.touch(now);
    this.spin = { yaw: clamp(vx, -3, 3) * 0.0055, pitch: clamp(vy, -3, 3) * 0.0045 };
  }

  pan(dx: number, dy: number, now: number) {
    this.steer(now);
    if (!this.focus) this.pivot = null;
    this.zoomGoal = null;
    this.camera.panX += dx;
    this.camera.panY += dy;
  }

  /** Zooms about a point of the drawing, which stays under the pointer the whole way. */
  zoomAt(factor: number, x: number, y: number, now: number) {
    this.steer(now);
    if (!this.focus) this.pivot = null;
    const base = this.zoomGoal ?? this.camera;
    const zoom = clamp(base.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const k = zoom / this.camera.zoom;
    const ax = x - this.width / 2;
    const ay = y - this.height / 2;
    this.zoomGoal = {
      zoom,
      panX: ax - (ax - this.camera.panX) * k,
      panY: ay - (ay - this.camera.panY) * k,
    };
    if (this.reduced) {
      Object.assign(this.camera, this.zoomGoal);
      this.zoomGoal = null;
    }
  }

  /**
   * Two fingers on the glass: moves by (dx, dy), then scales about (x, y). Applied at once, because
   * easing would leave the picture behind the fingers.
   */
  pinch(factor: number, x: number, y: number, dx: number, dy: number, now: number) {
    this.steer(now);
    this.zoomGoal = null;
    if (!this.focus) this.pivot = null;
    const c = this.camera;
    const zoom = clamp(c.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const k = zoom / c.zoom;
    const ax = x - this.width / 2;
    const ay = y - this.height / 2;
    c.zoom = zoom;
    c.panX = ax - (ax - c.panX - dx) * k;
    c.panY = ay - (ay - c.panY - dy) * k;
  }

  act(action: GraphAction, now: number) {
    if (action === "in" || action === "out") {
      this.zoomAt(action === "in" ? 1.35 : 1 / 1.35, this.width / 2, this.height / 2, now);
    } else if (action === "fit") {
      this.beforeFocus = null;
      this.pivot = null;
      this.steered = false;
      this.fly({ ...initialCamera, yaw: this.camera.yaw }, now);
      this.quietUntil = now + FIRST_QUIET_MS;
    } else {
      const goal = copyCamera(this.flight?.to ?? this.camera);
      this.turn(goal, action === "left" ? -Math.PI / 8 : Math.PI / 8, 0);
      this.fly(goal, now);
      this.steered = true;
      this.touch(now);
    }
  }

  // --- Time -------------------------------------------------------------------------------------

  /** Runs the settling job for up to `budget` ms. Returns whether it has finished. */
  private work(budget: number, now: number, starting: boolean): boolean {
    if (!this.job) return true;
    const until = performance.now() + budget;
    do {
      const step = this.job.next();
      if (step.done) {
        this.job = null;
        lastSettled = { signature: this.jobSignature, places: step.value };
        this.home = linkedLayout(this.model, step.value);
        if (!starting) this.aim(now, !this.steered);
        return true;
      }
    } while (performance.now() < until);
    return false;
  }

  private canDrift(): boolean {
    const c = this.flight?.to ?? this.camera;
    return (
      this.autoRotate &&
      !this.paused &&
      !this.reduced &&
      !this.holding &&
      this.awake &&
      this.posed &&
      this.selected === -1 &&
      this.hovered === -1 &&
      Math.abs(c.zoom - 1) < 0.02 &&
      Math.hypot(c.panX, c.panY) < 2
    );
  }

  /** True while the slow turn is the only thing happening, when every other frame is enough. */
  get onlyDrifting(): boolean {
    return this.drift > 0 && !this.travel && !this.flight && !this.zoomGoal && !this.settling && !this.job;
  }

  /**
   * Moves everything to `now`. Returns how long the drawing can sleep: 0 for "again next frame",
   * Infinity for "until something happens".
   */
  step(now: number): number {
    // Time spent hidden or asleep is dropped, never caught up with.
    const dt = this.clock < 0 ? 16 : clamp(now - this.clock, 0, 50);
    this.clock = now;
    if (this.job) this.work(7, now, false);
    let moving = this.job !== null;
    if (this.travel || this.settling) this.changed++;

    if (this.travel) {
      const t = (now - this.travel.start) / Math.max(1, this.travel.ms);
      const k = easeOut(t);
      for (let i = 0; i < this.pos.length; i++) this.pos[i] = mix(this.from[i], this.to[i], k);
      this.centre = [0, 1, 2].map((a) => mix(this.centreFrom[a], this.centreTo[a], k)) as Vec3;
      this.direct = mix(this.directFrom, this.directTo, k);
      if (t >= 1) {
        this.travel = null;
        this.pos.set(this.to);
      } else moving = true;
    }
    if (this.settling) {
      const quick = 1 - Math.exp(-dt / 42);
      const slow = 1 - Math.exp(-dt / 95);
      const busy = [
        this.nodeShow.ease(quick),
        this.nodeLit.ease(quick),
        this.edgeShow.ease(quick),
        this.edgeLit.ease(quick),
        this.bendFrom.ease(slow),
        this.bendTo.ease(slow),
      ];
      this.settling = busy.includes(true);
      moving ||= this.settling;
    }
    if (this.flight) {
      const { start, ms, from, to } = this.flight;
      const t = (now - start) / ms;
      const k = easeOut(t);
      const c = this.camera;
      c.yaw = mix(from.yaw, to.yaw, k);
      c.pitch = mix(from.pitch, to.pitch, k);
      c.zoom = mix(from.zoom, to.zoom, k);
      c.panX = mix(from.panX, to.panX, k);
      c.panY = mix(from.panY, to.panY, k);
      if (t >= 1) {
        this.camera = copyCamera(to);
        this.flight = null;
      } else moving = true;
    }
    if (this.zoomGoal) {
      // Zoom and pan share one factor, which is what keeps the pointer's spot fixed.
      const k = 1 - Math.exp(-dt / 60);
      const c = this.camera;
      const goal = this.zoomGoal;
      c.zoom = mix(c.zoom, goal.zoom, k);
      c.panX = mix(c.panX, goal.panX, k);
      c.panY = mix(c.panY, goal.panY, k);
      if (Math.abs(goal.zoom / c.zoom - 1) < 0.001) {
        Object.assign(c, goal);
        this.zoomGoal = null;
      } else moving = true;
    }
    if (this.spin.yaw || this.spin.pitch) {
      this.turn(this.camera, this.spin.yaw * dt, this.spin.pitch * dt);
      const keep = Math.exp(-dt / SPIN_MS);
      this.spin.yaw *= keep;
      this.spin.pitch *= keep;
      if (Math.hypot(this.spin.yaw, this.spin.pitch) < 0.00004) this.spin = { yaw: 0, pitch: 0 };
      else moving = true;
    }

    let wait = Infinity;
    if (this.canDrift()) {
      if (now >= this.quietUntil) {
        this.drift += (1 - this.drift) * (1 - Math.exp(-dt / 900));
        this.camera.yaw += DRIFT * dt * this.drift;
        moving = true;
      } else wait = this.quietUntil - now;
    } else this.drift = 0;
    return moving ? 0 : wait;
  }

  /**
   * Where the view will come to rest. This is the pose worth saving: one read in mid-flight would
   * bring the person back to a half-turned fan.
   */
  get destination(): GraphCamera {
    if (this.flight) return copyCamera(this.flight.to);
    const c = { ...copyCamera(this.camera), ...this.zoomGoal };
    // What is left of a fling, all at once: its speed times the time constant it decays with.
    if (this.spin.yaw || this.spin.pitch) this.turn(c, this.spin.yaw * SPIN_MS, this.spin.pitch * SPIN_MS);
    return c;
  }

  // --- What a frame needs -----------------------------------------------------------------------

  /** Projects every point and returns the view it used. */
  look(): View {
    const view = viewOf(this.camera, this.width, this.height);
    projectAll(view, this.pos, this.screen);
    return view;
  }

  /** The two control points of an edge right now, in the direction it is stored. */
  controls(index: number, out: Float32Array) {
    const { from, to, kind, lane } = this.model.edges[index];
    const { pos } = this;
    if (kind === "link") linkControls(pos, from, to, this.direct, lane, out);
    else fanControls(pos, from, to, MIDDLE, 0, this.home.sweep[from], out);
    const s = this.scratch;
    const forward = this.bendFrom.now[index];
    if (forward > 0) {
      fanControls(pos, from, to, this.centre, lane, this.sweep, s);
      for (let i = 0; i < 6; i++) out[i] = mix(out[i], s[i], forward);
    }
    const backward = this.bendTo.now[index];
    if (backward > 0) {
      fanControls(pos, to, from, this.centre, lane, this.sweep, s);
      for (let i = 0; i < 3; i++) {
        out[i] = mix(out[i], s[i + 3], backward);
        out[i + 3] = mix(out[i + 3], s[i], backward);
      }
    }
  }
}
