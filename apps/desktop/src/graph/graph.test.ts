import { describe, expect, test } from "bun:test";
import type { VaultGraph } from "../lib/api";
import { initialCamera } from "./contract";
import {
  HUB_OFFSET,
  fanControls,
  hitPoint,
  placeLabels,
  project,
  projectAll,
  viewOf,
  type LabelBox,
  type Vec3,
} from "./geometry";
import { GpuPainter } from "./gpu";
import { focusLayout, globeLayout, linkedLayout } from "./layout";
import { indexGraph } from "./model";
import { GraphPainter, best, outer } from "./paint";
import { DOT_SIZE, LOOK_SIZE, POINT_SIZE, Parts, type Dots, type Lines } from "./parts";
import { GraphScene } from "./scene";
import { settleLinks } from "./settle";

type Obj = VaultGraph["objects"][number];
const note = (id: string, over: Partial<Obj> = {}): Obj => ({
  id,
  type: "note",
  label: `Note ${id}`,
  canvasId: "inbox-id",
  primaryCollectionId: null,
  hostedCanvasId: null,
  ...over,
});
const link = (id: string, fromObjectId: string, toObjectId: string): VaultGraph["relationships"][number] => ({
  id,
  fromObjectId,
  toObjectId,
  type: "relatedTo",
  origin: "manual_picker",
  createdAt: 0,
});
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Two Collections, a Custom Canvas, a capture with no place, an empty Collection, 100 members. */
const vault: VaultGraph = {
  inboxId: "inbox-id",
  collections: [
    { id: "big", name: "Big" },
    { id: "small", name: "Small" },
    { id: "empty", name: "Empty" },
  ],
  objects: [
    ...range(100).map((i) => note(`b${i}`, { primaryCollectionId: "big" })),
    note("s0", { primaryCollectionId: "small" }),
    note("studio", { type: "custom_canvas", hostedCanvasId: "studio-canvas" }),
    note("desk", { canvasId: "studio-canvas", primaryCollectionId: "small" }),
    note("lost", { canvasId: "gone" }),
    note("alone"),
  ],
  relationships: [link("r1", "desk", "s0"), link("r2", "s0", "desk"), link("r3", "desk", "b7")],
};

const at = (points: Float32Array, i: number) => [...points.subarray(i * 3, i * 3 + 3)];
/** Runs the scene at 60 fps for `ms` and returns the time it ends at. */
const run = (scene: GraphScene, from: number, ms: number) => {
  let t = from;
  while (t < from + ms) scene.step((t += 16));
  return t;
};
const open = (graph = vault, camera = initialCamera) => {
  const scene = new GraphScene(camera);
  scene.setGraph(graph, "overview", 0);
  scene.resize(800, 600, 0);
  scene.step(0);
  return scene;
};

describe("v0_42 graph model", () => {
  test("v0_42 every line is a stored fact, and keys are the shared ones", () => {
    const m = indexGraph(vault);
    expect(m.nodes.length).toBe(1 + 3 + vault.objects.length);
    expect(m.nodes[0].key).toBe("inbox");
    expect(m.indexOf.has("collection:empty")).toBe(true);
    // Object `desk`: on Studio, filed in Small, and three Relationship rows, each kept.
    const desk = m.edgesOf[m.indexOf.get("object:desk")!].map((e) => m.edges[e].key).sort();
    expect(desk).toEqual(["filed:desk", "link:r1", "link:r2", "link:r3", "placed:desk"]);
    expect(m.nodes[m.indexOf.get("object:studio")!]).toMatchObject({ kind: "canvas", count: 1 });
  });

  test("v0_42 an unknown place draws no line, and a missing Inbox is not invented", () => {
    const m = indexGraph(vault);
    expect(m.edgesOf[m.indexOf.get("object:lost")!]).toEqual([]);
    const none = indexGraph({ ...vault, inboxId: null });
    expect(none.indexOf.has("inbox")).toBe(false);
    expect(none.edgesOf[none.indexOf.get("object:alone")!]).toEqual([]);
  });

  test("v0_42 names sort the way the panel sorts them", () => {
    const m = indexGraph({
      ...vault,
      objects: ["10", "2", "1"].map((n) => note(n, { label: `item ${n}` })),
      relationships: [],
    });
    const f = focusLayout(m, globeLayout(m, "overview").home, 0, false);
    expect(f.fan.map((i) => m.nodes[i].label)).toEqual(["item 1", "item 2", "item 10"]);
  });
});

describe("v0_42 graph layout", () => {
  const m = indexGraph(vault);

  test("v0_42 the globe gives every point its own finite place, the same one every time", () => {
    for (const grouping of ["overview", "collections"] as const) {
      const { home } = globeLayout(m, grouping);
      expect(home.every(Number.isFinite)).toBe(true);
      expect(new Set(m.nodes.map((_, i) => at(home, i).join())).size).toBe(m.nodes.length);
      expect(globeLayout(indexGraph(vault), grouping).home).toEqual(home);
    }
  });

  test("v0_42 an empty Vault and a single Object lay out", () => {
    const empty = indexGraph({ inboxId: null, objects: [], collections: [], relationships: [] });
    expect(globeLayout(empty, "overview").home.length).toBe(0);
    const one = indexGraph({ inboxId: null, objects: [note("x")], collections: [], relationships: [] });
    expect(globeLayout(one, "overview").home.every(Number.isFinite)).toBe(true);
    expect(focusLayout(one, globeLayout(one, "overview").home, 0, true).fan).toEqual([]);
  });

  test("v0_42 an Object on a Custom Canvas moves under its Collection only when asked", () => {
    const desk = m.edges.findIndex((e) => e.key === "placed:desk");
    const filed = m.edges.findIndex((e) => e.key === "filed:desk");
    const overview = globeLayout(m, "overview").rest;
    expect([overview[desk], overview[filed]]).toEqual([1, 0]);
    const collections = globeLayout(m, "collections").rest;
    expect([collections[desk], collections[filed]]).toEqual([0, 1]);
  });

  test("v0_42 a focus moves its neighbours into the fan and nothing else", () => {
    const { home } = globeLayout(m, "overview");
    const small = m.indexOf.get("collection:small")!;
    const f = focusLayout(m, home, small, false);
    expect(f.fan.map((i) => m.nodes[i].key).sort()).toEqual(["object:desk", "object:s0"]);
    m.nodes.forEach((_, i) => {
      if (!f.fan.includes(i)) expect(at(f.target, i)).toEqual(at(home, i));
    });
    const desk = focusLayout(m, home, m.indexOf.get("object:desk")!, false);
    expect(desk.fan.map((i) => m.nodes[i].key).sort()).toEqual(["object:b7", "object:s0"]);
    expect(desk.places.map((i) => m.nodes[i].key).sort()).toEqual(["collection:small", "object:studio"]);
  });
});

describe("v0_42 relationships grouping", () => {
  const settle = (graph: VaultGraph) => {
    const job = settleLinks(indexGraph(graph));
    let step = job.next();
    while (!step.done) step = job.next();
    return step.value;
  };
  // Two tight groups in different Collections, and one Note linking them.
  const pairs = (p: string) => range(6).flatMap((a) => range(a).map((b) => link(`${p}${a}${b}`, `${p}${a}`, `${p}${b}`)));
  const clusters: VaultGraph = {
    inboxId: "inbox-id",
    collections: [],
    objects: [...range(6).flatMap((i) => [note(`x${i}`), note(`y${i}`)]), note("bridge"), note("alone")],
    relationships: [...pairs("x"), ...pairs("y"), link("p", "bridge", "x0"), link("q", "bridge", "y0")],
  };

  test("v0_42 settles the same way twice, and in any row order", () => {
    const shuffled = { ...clusters, relationships: [...clusters.relationships].reverse() };
    expect(settle(shuffled)).toEqual(settle(clusters));
  });

  test("v0_42 linked Objects end up together and the bridge between them", () => {
    const places = settle(clusters);
    const far = (a: string, b: string) => {
      const [p, q] = [places.get(`object:${a}`)!, places.get(`object:${b}`)!];
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    };
    const inside = Math.max(...range(6).map((i) => far("x0", `x${i}`)));
    const across = Math.min(...range(6).map((i) => far("x1", `y${i}`)));
    expect(across).toBeGreaterThan(inside);
    expect(far("bridge", "x0")).toBeLessThan(far("x0", "y0"));
    // Unlinked: not pulled anywhere, but still on screen.
    expect(places.has("object:alone")).toBe(false);
    const m = indexGraph(clusters);
    const layout = linkedLayout(m, places);
    expect(layout.hidden[m.indexOf.get("object:alone")!]).toBe(0);
    expect(layout.home.every(Number.isFinite)).toBe(true);
  });
});

describe("v0_42 geometry", () => {
  test("v0_42 half a turn mirrors a point across the middle", () => {
    const out = new Float32Array(6);
    const pose = { ...initialCamera, pitch: 0 };
    project(viewOf(pose, 800, 600), 0.5, 0.2, 0.3, out, 0);
    project(viewOf({ ...pose, yaw: Math.PI }, 800, 600), 0.5, 0.2, 0.3, out, 3);
    expect(out[0] + out[3]).toBeCloseTo(800, 2);
    expect(out[1]).toBeCloseTo(out[4], 2);
    expect(out[2]).toBeCloseTo(-out[5], 4);
  });

  test("v0_42 names never overlap or leave the drawing, and the first one wins", () => {
    const box = (id: number, x: number, y: number): LabelBox => ({ id, x, y, gap: 5, width: 60, height: 13, side: 1 });
    const kept = placeLabels([box(1, 50, 50), box(2, 60, 55), box(3, 50, 70), box(4, 170, 50)], 200, 100, []);
    expect(kept.map((r) => r.id)).toEqual([1, 3]);
  });

  test("v0_42 of two points under the pointer the front one is hit", () => {
    const p = (id: number, x: number, depth: number) => ({ id, x, y: 0, depth, radius: 4 });
    expect(hitPoint([p(1, 0, -1), p(2, 1, 1)], 0, 0, 3)).toBe(2);
    expect(hitPoint([p(1, 0, -1), p(2, 12, 1)], 0, 0, 3)).toBe(1);
    expect(hitPoint([p(1, 40, 0)], 0, 0, 3)).toBe(-1);
  });

  test("v0_42 the bright outer part of a curve lies on the curve", () => {
    const tail = outer([0, 0, 10, 0, 20, 30, 40, 40], 0.5);
    // Halfway along, (0 + 3·10 + 3·20 + 40) / 8 and (0 + 0 + 3·30 + 40) / 8.
    expect(tail.slice(0, 2)).toEqual([16.25, 16.25]);
    expect(tail.slice(6)).toEqual([40, 40]);
  });
});

describe("v0_42 graph motion", () => {
  test("v0_42 a click in mid-flight carries on from what is on screen", () => {
    const scene = open();
    scene.setSelected("collection:big", 0);
    let t = run(scene, 0, 200);
    const before = { pos: scene.pos.slice(), camera: { ...scene.camera } };
    scene.setSelected("collection:small", t);
    scene.step(++t);
    const jump = Math.max(...scene.pos.map((v, i) => Math.abs(v - before.pos[i])));
    expect(jump).toBeLessThan(0.03);
    expect(Math.abs(scene.camera.yaw - before.camera.yaw)).toBeLessThan(0.05);
    run(scene, t, 1500);
    expect([...scene.pos]).toEqual([...scene.focus!.target]);
  });

  test("v0_42 clearing the focus restores the exact view and places", () => {
    const scene = open();
    scene.zoomAt(1.5, 300, 200, 0);
    scene.orbit(80, 20, 10);
    let t = run(scene, 10, 1000);
    const camera = { ...scene.camera };
    const pos = [...scene.pos];
    scene.setSelected("object:desk", t);
    t = run(scene, t, 1000);
    expect({ ...scene.camera }).not.toEqual(camera);
    scene.setSelected(null, t);
    run(scene, t, 1500);
    expect([...scene.pos]).toEqual(pos);
    expect(Math.cos(scene.camera.yaw)).toBeCloseTo(Math.cos(camera.yaw), 6);
    expect(scene.camera.zoom).toBeCloseTo(camera.zoom, 6);
    expect(scene.camera.panX).toBeCloseTo(camera.panX, 6);
  });

  test("v0_42 Back keeps the saved view, and Show in Graph arrives at the Object", () => {
    const saved = { yaw: 1, pitch: 0.2, zoom: 2, panX: 30, panY: -10 };
    const back = new GraphScene(saved);
    back.setGraph(vault, "overview", 0);
    back.setSelected("object:desk", 0);
    back.resize(800, 600, 0);
    run(back, 0, 800);
    expect({ ...back.camera }).toEqual(saved);

    const shown = new GraphScene(initialCamera);
    shown.setGraph(vault, "overview", 0);
    shown.setSelected("object:desk", 0);
    shown.resize(800, 600, 0);
    expect({ ...shown.camera }).not.toEqual(initialCamera);
    expect([...shown.pos]).toEqual([...shown.focus!.target]);
  });

  test("v0_42 zooming keeps the spot under the pointer still", () => {
    const scene = open();
    const i = scene.model.indexOf.get("object:b7")! * 3;
    scene.look();
    const [x, y] = [scene.screen[i], scene.screen[i + 1]];
    scene.zoomAt(2, x, y, 0);
    let t = 0;
    for (const _ of range(60)) {
      scene.step((t += 16));
      scene.look();
      expect(scene.screen[i]).toBeCloseTo(x, 1);
      expect(scene.screen[i + 1]).toBeCloseTo(y, 1);
    }
    expect(scene.camera.zoom).toBeCloseTo(2, 5);
  });

  test("v0_42 an open fan stays on screen through a whole turn", () => {
    const scene = open();
    scene.setSelected("collection:big", 0);
    const t = run(scene, 0, 1200);
    for (const _ of range(40)) {
      scene.orbit((Math.PI * 2) / 40 / 0.0055, 0, t);
      scene.look();
      for (const i of [scene.selected, ...scene.focus!.fan]) {
        expect(scene.screen[i * 3]).toBeGreaterThan(-20);
        expect(scene.screen[i * 3]).toBeLessThan(820);
      }
      const across = scene.focus!.fan.map((i) => scene.screen[i * 3]);
      // Turned about the Vault's centre, the fan would swing to one side of the drawing.
      const middle = (Math.min(...across) + Math.max(...across)) / 2;
      expect(Math.abs(middle - 400)).toBeLessThan(75);
    }
  });

  test("v0_42 reduced motion goes straight there", () => {
    const scene = open();
    scene.reduced = true;
    scene.setSelected("collection:big", 0);
    expect([...scene.pos]).toEqual([...scene.focus!.target]);
    expect(scene.step(16)).toBe(Infinity);
    scene.autoRotate = true;
    scene.setSelected(null, 16);
    expect(scene.step(20_000)).toBe(Infinity);
  });

  test("v0_42 the slow turn waits, holds for a selection or hover, and never catches up", () => {
    const scene = open();
    scene.autoRotate = true;
    const start = scene.camera.yaw;
    run(scene, 0, 1000);
    expect(scene.camera.yaw).toBe(start);
    let t = run(scene, 1000, 9000);
    const turned = scene.camera.yaw - start;
    // Two degrees a second at most, after the pause.
    expect(turned).toBeGreaterThan(0.1);
    expect(turned).toBeLessThan((9 * Math.PI) / 90);
    // A minute behind another window is not made up for.
    const slept = scene.camera.yaw;
    scene.step((t += 60_000));
    expect(scene.camera.yaw - slept).toBeLessThan(0.002);

    scene.setHovered("inbox");
    const held = scene.camera.yaw;
    t = run(scene, t, 8000);
    expect(scene.camera.yaw).toBe(held);
    scene.setHovered(null);
    scene.paused = true;
    run(scene, t, 8000);
    expect(scene.camera.yaw).toBe(held);
  });

  test("v0_42 a new link or a swapped Object while a large Vault re-settles leaves nothing undefined", () => {
    const n = 2500;
    const objects = range(n).map((i) => note(`n${i}`));
    const relationships = range(n - 1).map((i) => link(`l${i}`, `n${i + 1}`, `n${Math.floor(i / 3)}`));
    const large: VaultGraph = { inboxId: "inbox-id", collections: [], objects, relationships };
    const scene = new GraphScene(initialCamera);
    scene.setGraph(large, "relationships", 0);
    scene.resize(800, 600, 0);
    const sound = () => {
      scene.step(32);
      for (const list of [scene.pos, scene.edgeShow.goal, scene.edgeShow.now, scene.nodeShow.goal]) {
        expect(list.every(Number.isFinite)).toBe(true);
      }
      expect(scene.edgeShow.goal.length).toBe(scene.model.edges.length);
      expect(scene.onlyDrifting).toBe(false);
    };
    sound();
    const linked = { ...large, relationships: [...relationships, link("new", "n9", "n2400")] };
    scene.setGraph(linked, "relationships", 16);
    sound();
    const swapped = { ...linked, objects: [...objects.slice(0, -1), note("other")], relationships: relationships.slice(0, -1) };
    scene.setGraph(swapped, "relationships", 24);
    sound();
    // Let it finish: the new arrangement belongs to the newest snapshot.
    let t = 32;
    for (let i = 0; i < 5000 && scene.step((t += 16)) === 0; i++);
    expect(scene.pos.every(Number.isFinite)).toBe(true);
    expect(scene.edgeShow.goal[scene.model.edges.findIndex((e) => e.key === "link:l0")]).toBe(1);
  });

  test("v0_42 with nothing moving the drawing sleeps", () => {
    const scene = open();
    run(scene, 0, 500);
    expect(scene.step(600)).toBe(Infinity);
  });

  test("v0_42 a refresh keeps places and a view the person set", () => {
    const scene = open();
    scene.setSelected("collection:big", 0);
    let t = run(scene, 0, 1200);
    scene.orbit(100, 0, t);
    t = run(scene, t, 200);
    const camera = { ...scene.camera };
    const inbox = at(scene.pos, scene.model.indexOf.get("inbox")!);
    scene.setGraph({ ...vault, relationships: [] }, "overview", t);
    run(scene, t, 1000);
    expect({ ...scene.camera }).toEqual(camera);
    expect(scene.selected).toBe(scene.model.indexOf.get("collection:big")!);
    expect(at(scene.pos, scene.model.indexOf.get("inbox")!)).toEqual(inbox);
  });
});

/** A context that counts what matters here and ignores the rest. */
const stub = () => {
  const seen = { measured: 0, strokes: 0, curves: 0, names: new Map<string, number>() };
  const state: Record<string, unknown> = {
    globalAlpha: 1,
    measureText: (s: string) => (seen.measured++, { width: s.length * 5.6 }),
    fillText: (s: string) => seen.names.set(s, state.globalAlpha as number),
    bezierCurveTo: () => seen.curves++,
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
  };
  const ctx = new Proxy(state, { get: (o, k: string) => (k in o ? o[k] : () => undefined) });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, seen };
};
const painter = () =>
  new GraphPainter({
    ground: [0, 0, 0],
    ink: [255, 255, 255],
    quiet: [128, 128, 128],
    accent: [200, 200, 200],
    onAccent: [0, 0, 0],
    dark: true,
    family: "x",
    medium: "500",
    strong: "600",
  });

describe("v0_42 leaving, pinching and names", () => {
  test("v0_42 a pose saved in mid-flight is the one the view settles at", () => {
    const scene = open();
    const settlesAtSaved = (t: number) => {
      const saved = scene.destination;
      expect(saved).not.toEqual({ ...scene.camera });
      const end = run(scene, t, 2000);
      for (const k of ["yaw", "pitch", "zoom", "panX", "panY"] as const) {
        expect(scene.camera[k]).toBeCloseTo(saved[k], 5);
      }
      return end;
    };
    scene.setSelected("collection:big", 0);
    let t = settlesAtSaved(run(scene, 0, 120));
    scene.zoomAt(1.6, 300, 200, t);
    t = settlesAtSaved(run(scene, t, 32));
    scene.act("left", t);
    t = settlesAtSaved(run(scene, t, 50));

    scene.fling(1.5, 0, t);
    const flung = scene.destination;
    run(scene, t, 3000);
    expect(Math.abs(scene.camera.yaw - flung.yaw)).toBeLessThan(0.08);
    expect(Math.abs(scene.camera.panX - flung.panX)).toBeLessThan(15);
    expect(scene.destination).toEqual({ ...scene.camera });
  });

  test("v0_42 fingers spread to twice the distance zoom to twice the size, however often they report", () => {
    for (const perFrame of [1, 2, 4]) {
      const scene = open();
      const i = scene.model.indexOf.get("object:b7")! * 3;
      scene.look();
      const [x, y] = [scene.screen[i], scene.screen[i + 1]];
      const moves = 30 * perFrame;
      let t = 0;
      for (const n of range(moves)) {
        // The fingers also drift 60 pixels to the right, and the point between them follows.
        const dx = 60 / moves;
        scene.pinch(2 ** (1 / moves), x + dx * (n + 1), y, dx, 0, t);
        if (n % perFrame === 0) scene.step((t += 16));
      }
      scene.look();
      expect(scene.camera.zoom).toBeCloseTo(2, 5);
      expect(scene.screen[i]).toBeCloseTo(x + 60, 1);
      expect(scene.screen[i + 1]).toBeCloseTo(y, 1);
    }
  });

  test("v0_42 a container with thousands of members tries few names but draws every line", () => {
    const n = 7000;
    const scene = open({ ...vault, objects: range(n).map((i) => note(`m${i}`)), relationships: [] });
    scene.setSelected("inbox", 0);
    let t = run(scene, 0, 1200);
    const { ctx, seen } = stub();
    const p = painter();
    p.paint(ctx, scene, t);
    // Each name is measured once or twice as it is cut to size, and only the first time.
    expect(seen.measured).toBeLessThan(1000);
    expect(p.labels.length).toBeGreaterThan(10);
    seen.measured = seen.curves = 0;
    p.paint(ctx, scene, (t += 16));
    expect(seen.measured).toBeLessThan(20);
    // Two strokes per line: the whole curve and its brighter half.
    expect(seen.curves).toBe(n * 2);
  });

  test("v0_42 a refresh leaves the names that are still there alone, and fades in the new one", () => {
    const small: VaultGraph = {
      ...vault,
      objects: [note("a", { primaryCollectionId: "big" }), note("b", { primaryCollectionId: "small" })],
      relationships: [],
    };
    const scene = open(small);
    const { ctx, seen } = stub();
    const p = painter();
    let t = 0;
    for (const _ of range(60)) {
      scene.step((t += 16));
      p.paint(ctx, scene, t);
    }
    const before = new Map(seen.names);
    expect(before.has("Big")).toBe(true);
    seen.names.clear();
    // Listed first, so every point after it gets a new number.
    const more = { ...small, collections: [{ id: "new", name: "Added" }, ...small.collections] };
    scene.setGraph(more, "overview", t);
    scene.step((t += 16));
    p.paint(ctx, scene, t);
    for (const [name, alpha] of before) {
      if (seen.names.has(name)) expect(seen.names.get(name)).toBeGreaterThan(alpha * 0.7);
    }
    expect(seen.names.get("Inbox")).toBeCloseTo(before.get("Inbox")!, 1);
    expect(seen.names.get("Added") ?? 0).toBeLessThan(0.5);
  });
});

describe("v0_42_1 things that were just added", () => {
  const lit = (scene: GraphScene) => scene.model.nodes.filter((_, i) => scene.nodeLit.goal[i] === 1).map((n) => n.key);

  test("v0_42_1 several points light up without a selection, and go out again", () => {
    const scene = open();
    scene.setMarked(["object:alone", "object:b3", "object:not-here"]);
    expect(lit(scene).sort()).toEqual(["object:alone", "object:b3"]);
    expect(scene.selected).toBe(-1);
    // Everything else steps back, or among thousands they would be lost.
    expect(scene.nodeShow.goal[scene.model.indexOf.get("object:b4")!]).toBeLessThan(1);
    scene.setMarked([]);
    expect(lit(scene)).toEqual([]);
    expect(scene.nodeShow.goal[scene.model.indexOf.get("object:b4")!]).toBe(1);
  });

  test("v0_42_1 a refresh renumbers the points and keeps the same ones lit", () => {
    const scene = open();
    scene.setMarked(["object:alone"]);
    const before = scene.model.indexOf.get("object:alone");
    scene.setGraph({ ...vault, objects: [note("first"), ...vault.objects.slice(20)] }, "overview", 10);
    expect(scene.model.indexOf.get("object:alone")).not.toBe(before);
    expect(lit(scene)).toEqual(["object:alone"]);
  });
});

describe("v0_42_2 a large Vault", () => {
  const large = (n: number): VaultGraph => ({
    ...vault,
    objects: range(n).map((i) => note(`m${i}`, { primaryCollectionId: i % 2 ? "big" : "small" })),
    relationships: range(300).map((i) => link(`l${i}`, `m${i + 1}`, `m${i % 7}`)),
  });
  /** What a painter would draw, as plain lists. */
  const contents = (parts: Parts) => {
    const lines = (l: Lines) => [
      [...l.points.subarray(0, l.count * POINT_SIZE)],
      [...l.look.subarray(0, l.count * LOOK_SIZE)],
    ];
    const dots = (d: Dots) => [[...d.node.subarray(0, d.count)], [...d.data.subarray(0, d.count * DOT_SIZE)]];
    return [
      ...[parts.back, parts.lit].map((p) => [lines(p.lines), dots(p.dots), p.marks, p.share]),
      lines(parts.glow),
      lines(parts.arrows),
      parts.containers,
      parts.linked,
    ];
  };

  test("v0_42_2 turning, panning and zooming work nothing out again", () => {
    const scene = open(large(3000));
    scene.setSelected("inbox", 0);
    let t = run(scene, 0, 1500);
    const parts = new Parts();
    parts.refresh(scene, true);
    const { version } = parts;
    scene.orbit(40, 10, t);
    scene.pan(5, 5, t);
    scene.zoomAt(1.4, 200, 200, t);
    for (const _ of range(30)) {
      scene.step((t += 16));
      scene.look();
      parts.refresh(scene, true);
    }
    expect(parts.version).toBe(version);
    scene.setHovered("object:m5");
    parts.refresh(scene, true);
    expect(parts.version).toBe(version + 1);
  });

  test("v0_42_2 what is kept is always what would be worked out afresh", () => {
    const scene = open();
    const kept = new Parts();
    let t = 0;
    const steps: (() => void)[] = [
      () => scene.setHovered("object:b3"),
      () => scene.setSelected("collection:big", t),
      () => scene.setSelected("object:desk", t),
      () => scene.setHovered(null),
      () => scene.setMarked(["object:alone", "object:b9"]),
      () => scene.setGraph({ ...vault, objects: [note("first"), ...vault.objects] }, "overview", t),
      () => scene.setGraph(vault, "relationships", t),
      () => scene.setSelected(null, t),
      () => scene.setMarked([]),
      () => scene.setGraph(vault, "collections", t),
    ];
    for (const change of steps) {
      change();
      for (const _ of range(60)) {
        scene.step((t += 16));
        kept.refresh(scene, true);
        const fresh = new Parts();
        fresh.refresh(scene, true);
        expect(contents(kept)).toEqual(contents(fresh));
      }
    }
  });

  test("v0_42_2 all points at once land where each one does alone", () => {
    const view = viewOf({ yaw: 0.7, pitch: -0.4, zoom: 1.8, panX: 12, panY: -7 }, 800, 600);
    const points = Float32Array.from(range(30), (i) => Math.sin(i * 12.9898));
    const all = new Float32Array(30);
    const one = new Float32Array(30);
    projectAll(view, points, all);
    for (const i of range(10)) project(view, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], one, i * 3);
    expect(all).toEqual(one);
  });

  test("v0_42_2 a fan's waist swings behind its hub by the hub's own angle", () => {
    const centre: Vec3 = [0.1, -0.2, 0.05];
    for (const turn of range(12).map((i) => (i / 12) * Math.PI * 2)) {
      const points = Float32Array.from([Math.cos(turn), 0.3, Math.sin(turn), 0.2, 0.9, -0.4]);
      const out = new Float32Array(6);
      fanControls(points, 0, 1, centre, 1, 0.8, out);
      const [hx, hz] = [points[0] - centre[0], points[2] - centre[2]];
      const facing = Math.atan2(hz, hx) - HUB_OFFSET;
      const reach = Math.hypot(hx, hz);
      expect(out[0]).toBeCloseTo(centre[0] + hx * 0.12 - Math.cos(facing) * reach * 0.36 * 0.8, 5);
      expect(out[2]).toBeCloseTo(centre[2] + hz * 0.12 - Math.sin(facing) * reach * 0.36 * 0.8, 5);
      expect(out[3]).toBeCloseTo(centre[0] + (points[3] - centre[0]) * 0.14 - Math.sin(facing) * 0.09 * reach, 5);
    }
    // A hub in the very middle has no direction. It must not become a missing number.
    const out = new Float32Array(6);
    fanControls(new Float32Array(6), 0, 1, [0, 0, 0], 0, 1, out);
    expect(out.every(Number.isFinite)).toBe(true);
  });

  test("v0_42_2 the best few are the first of the whole list in order", () => {
    const pool = range(500);
    const score = (i: number) => (i * 7919) % 83;
    const rank = Int32Array.from(pool, (i) => (i * 104729) % 500);
    const sorted = [...pool].sort((a, b) => score(b) - score(a) || rank[a] - rank[b]);
    for (const count of [0, 1, 40, 500, 600]) expect(best(pool, count, score, rank)).toEqual(sorted.slice(0, count));
  });

  test("v0_42_2 without a graphics card a moving fan is sketched, with every point still there", () => {
    const n = 7000;
    const scene = open({ ...vault, objects: range(n).map((i) => note(`m${i}`)), relationships: [] });
    scene.setSelected("inbox", 0);
    const t = run(scene, 0, 1200);
    const { ctx, seen } = stub();
    const widths: number[] = [];
    let points = 0;
    Object.assign(ctx, {
      stroke: () => widths.push(ctx.lineWidth),
      arc: () => points++,
      rect: () => points++,
    });
    const p = painter();
    p.paint(ctx, scene, t, { sketch: 1 / 1.5 });
    expect(seen.curves).toBeGreaterThan(1500);
    expect(seen.curves).toBeLessThanOrEqual(2400);
    expect(points).toBeGreaterThanOrEqual(n);
    // Only the rings of the Inbox and the three empty Collections are wider.
    expect(widths.filter((w) => w > 1 / 1.5).length).toBe(4);
  });

  test("v0_42_2 a sketch leaves out an arrow with its line, and the full picture has them all", () => {
    const n = 7000;
    const objects = [note("hub"), ...range(n).map((i) => note(`m${i}`))];
    const scene = open({ ...vault, objects, relationships: range(n).map((i) => link(`r${i}`, "hub", `m${i}`)) });
    scene.setSelected("object:hub", 0);
    const t = run(scene, 0, 1200);
    const arrows = (sketch?: number) => {
      const { ctx } = stub();
      let turned = 0;
      Object.assign(ctx, { save: () => undefined, restore: () => undefined, translate: () => undefined, rotate: () => turned++ });
      painter().paint(ctx, scene, t, { sketch });
      return turned;
    };
    const full = arrows();
    expect(full).toBeGreaterThan(5000);
    expect(arrows(1 / 1.5)).toBeLessThan(full / 4);
    expect(arrows(1 / 1.5)).toBeGreaterThan(300);
  });

  test("v0_42_2 a huge fan stays a gradient: its lines get fainter, but never vanish", () => {
    const light = (n: number) => {
      const scene = open({ ...vault, objects: range(n).map((i) => note(`m${i}`)), relationships: [] });
      scene.setSelected("inbox", 0);
      run(scene, 0, 1200);
      const parts = new Parts();
      parts.refresh(scene, true);
      expect(parts.lit.lines.count).toBe(n);
      return parts.lit.lines.look[0];
    };
    // Up to 700 lines nothing changes.
    expect(light(690)).toBeCloseTo(light(400), 5);
    expect(light(2000)).toBeLessThan(light(690) / 2);
    expect(light(10000)).toBeLessThan(light(2000) / 2);
    // Brightness is drawn in 40 steps, and less than half of one is nothing at all.
    expect(light(10000)).toBeGreaterThan(0.5 / 40);
    expect(light(40000)).toBeGreaterThan(0.5 / 40);
  });

  test("v0_42_2 a much smaller snapshot gives the room of the large one back", () => {
    const scene = open({ ...vault, objects: range(9000).map((i) => note(`m${i}`)), relationships: [] });
    const p = painter();
    p.paint(stub().ctx, scene, 0);
    const parts = (p as unknown as { parts: Parts }).parts;
    expect(parts.back.dots.data.length).toBeGreaterThan(9000);
    scene.setGraph({ ...vault, objects: [note("m1")], relationships: [] }, "overview", 10);
    p.paint(stub().ctx, scene, 16);
    expect(parts.back.dots.data.length).toBeLessThan(100);
  });

  describe("on the graphics card", () => {
    /** A graphics card that notes what it is told. Any name in capitals is a constant of its own. */
    const card = (renderer = "ANGLE (NVIDIA)") => {
      const calls: [string, unknown[]][] = [];
      const say = { compiled: true, linked: true, complete: true, largest: 16384, full: false };
      // What a shader asks for, by name, as a driver would report it. A setting that no shader has
      // gets no location, so a misspelt one shows.
      const asks = new Map<object, string[]>();
      const sources = new Map<object, string>();
      const made = (): object => ({});
      const own: Record<string, unknown> = {
        getExtension: (name: string) =>
          name === "KHR_parallel_shader_compile"
            ? { COMPLETION_STATUS_KHR: "done" }
            : name === "WEBGL_debug_renderer_info"
              ? { UNMASKED_RENDERER_WEBGL: "renderer" }
              : { loseContext: () => calls.push(["loseContext", []]) },
        getParameter: (what: string) => (what === "renderer" ? renderer : null),
        getProgramParameter: (_: unknown, what: string) =>
          what === "done" ? say.compiled : what === "LINK_STATUS" ? say.linked : (asks.get(_ as object)?.length ?? 0),
        isContextLost: () => false,
        createShader: made,
        createProgram: () => {
          const program = made();
          asks.set(program, []);
          return program;
        },
        shaderSource: (shader: object, source: string) => sources.set(shader, source),
        attachShader: (program: object, shader: object) => {
          const names = [...sources.get(shader)!.matchAll(/^uniform (?:highp )?\w+ (\w+)/gm)].map((m) => m[1]);
          asks.set(program, [...new Set([...asks.get(program)!, ...names])]);
        },
        getActiveUniform: (program: object, i: number) => ({ name: asks.get(program)![i] }),
        getUniformLocation: (program: object, name: string) => (asks.get(program)!.includes(name) ? name : null),
        checkFramebufferStatus: () => (say.complete ? "FRAMEBUFFER_COMPLETE" : "FRAMEBUFFER_UNSUPPORTED"),
        getError: () => (say.full ? "OUT_OF_MEMORY" : "NO_ERROR"),
      };
      const gl = new Proxy(own, {
        get: (o, k: string) =>
          k === "drawingBufferWidth" ? Math.min(canvas.width, say.largest)
          : k === "drawingBufferHeight" ? Math.min(canvas.height, say.largest)
          : k in o ? o[k] : /^[A-Z0-9_]+$/.test(k) ? k : (...a: unknown[]) => (calls.push([k, a]), {}),
      }) as unknown as WebGL2RenderingContext;
      const heard = new Map<string, (e: unknown) => void>();
      const canvas = {
        width: 300,
        height: 150,
        getContext: () => gl,
        addEventListener: (name: string, f: (e: unknown) => void) => heard.set(name, f),
        removeEventListener: (name: string) => heard.delete(name),
        remove: () => calls.push(["remove", []]),
      } as unknown as HTMLCanvasElement;
      const drawn = () =>
        calls.filter(([k]) => k === "drawArraysInstanced").map(([, a]) => ({ corners: a[2] as number, count: a[3] as number }));
      const sent = () => calls.filter(([k]) => k === "bufferData").reduce((sum, [, a]) => sum + (a[4] as number), 0);
      return { gl, canvas, calls, say, heard, drawn, sent };
    };

    test("v0_42_2 every line of a fan is drawn, and a turn sends none of them again", () => {
      const n = 7000;
      const scene = open({ ...vault, objects: range(n).map((i) => note(`m${i}`)), relationships: [] });
      scene.setSelected("inbox", 0);
      const t = run(scene, 0, 1200);
      const c = card();
      const gpu = new GpuPainter(c.canvas, c.gl, () => undefined);
      expect(gpu.ready).toBe(true);
      expect(gpu.resize(1200, 900, 1.5)).toBe(true);
      const { ctx, seen } = stub();
      const p = painter();
      p.paint(ctx, scene, t, { gpu });
      // Lines are strips of more than four corners.
      expect(c.drawn().filter((d) => d.corners > 4).map((d) => d.count)).toEqual([n]);
      expect(c.sent()).toBeGreaterThan(n * (POINT_SIZE + LOOK_SIZE + DOT_SIZE));
      // The names stay on the 2D canvas, and nothing else does.
      expect(seen.curves).toBe(0);
      expect(p.labels.length).toBeGreaterThan(10);

      c.calls.length = 0;
      scene.orbit(30, 0, t);
      p.paint(ctx, scene, t + 16, { gpu });
      expect(c.drawn().filter((d) => d.corners > 4).map((d) => d.count)).toEqual([n]);
      // Only the few containers, which are put in order of depth.
      expect(c.sent()).toBeLessThan(100);

      c.calls.length = 0;
      scene.setHovered("object:m5");
      scene.step(t + 32);
      p.paint(ctx, scene, t + 32, { gpu });
      expect(c.sent()).toBeGreaterThan(n);
      gpu.dispose();
    });

    test("v0_42_2 points stay beside their names at 150%, where a width is not a whole number of pixels", () => {
      const scene = open();
      scene.resize(733, 624, 0);
      const c = card();
      const gpu = new GpuPainter(c.canvas, c.gl, () => undefined);
      expect(gpu.ready).toBe(true);
      expect(gpu.resize(Math.round(733 * 1.5), 936, 1.5)).toBe(true);
      painter().paint(stub().ctx, scene, 0, { gpu });
      // 1100 pixels over 733 would be 1.5007, and half a pixel out at the far side.
      const sizes = c.calls.filter(([k, a]) => k === "uniform3f" && a[0] === "u_canvas").map(([, a]) => a.slice(1));
      expect(sizes.length).toBeGreaterThan(3);
      // Every other shape needs the angle and the place too.
      for (const name of ["u_turn", "u_place"]) expect(c.calls.some(([, a]) => a[0] === name)).toBe(true);
      for (const size of sizes) expect(size).toEqual([1100, 936, 1.5]);
      gpu.dispose();
    });

    test("v0_42_2 it is only used once it is ready, and not while the card is gone", () => {
      const c = card();
      c.say.compiled = false;
      let changes = 0;
      const gpu = new GpuPainter(c.canvas, c.gl, () => changes++);
      expect(gpu.ready).toBe(false);
      c.say.compiled = true;
      expect(gpu.ready).toBe(true);

      let kept = false;
      c.heard.get("webglcontextlost")!({ preventDefault: () => (kept = true) });
      expect([gpu.ready, kept, changes]).toEqual([false, true, 1]);
      c.calls.length = 0;
      c.heard.get("webglcontextrestored")!({});
      expect([gpu.ready, changes]).toEqual([true, 2]);
      // Nothing survives a lost card, so the shaders are built again.
      expect(c.calls.filter(([k]) => k === "linkProgram").length).toBeGreaterThan(3);
      gpu.dispose();
      expect(c.heard.size).toBe(0);
      expect(c.calls.some(([k]) => k === "loseContext") && c.calls.some(([k]) => k === "remove")).toBe(true);
    });

    test("v0_42_2 a view that stands still is drawn again when the shaders are done, and after a lost card", async () => {
      const scene = open({ ...vault, objects: range(40).map((i) => note(`m${i}`)), relationships: [] });
      const c = card();
      c.say.compiled = false;
      let changes = 0;
      const gpu = new GpuPainter(c.canvas, c.gl, () => changes++);
      await new Promise((done) => setTimeout(done, 60));
      expect(changes).toBe(0);
      c.say.compiled = true;
      // Nobody asks whether it is ready: it has to speak up by itself.
      for (let i = 0; i < 40 && !changes; i++) await new Promise((done) => setTimeout(done, 25));
      expect(changes).toBe(1);

      const p = painter();
      const draw = () => {
        c.calls.length = 0;
        expect(gpu.ready && gpu.resize(1200, 900, 1.5)).toBe(true);
        p.paint(stub().ctx, scene, 0, { gpu });
        return c.sent();
      };
      const whole = draw();
      expect(draw()).toBeLessThan(whole);
      c.heard.get("webglcontextlost")!({ preventDefault: () => undefined });
      c.heard.get("webglcontextrestored")!({});
      // The scene hasn't changed, but the new context holds nothing of it.
      expect(draw()).toBe(whole);
      gpu.dispose();
    });

    test("v0_42_2 a card without room for the picture is let go of, not drawn on", () => {
      const said = console.error;
      console.error = () => undefined;
      const scene = open();
      const tried = (say: Partial<ReturnType<typeof card>["say"]>) => {
        const c = card();
        Object.assign(c.say, say);
        let changes = 0;
        const gpu = new GpuPainter(c.canvas, c.gl, () => changes++);
        const fits = gpu.ready && gpu.resize(1200, 900, 1.5);
        if (fits) painter().paint(stub().ctx, scene, 0, { gpu });
        const result = [fits, gpu.broken, changes];
        gpu.dispose();
        return result;
      };
      expect(tried({})).toEqual([true, false, 0]);
      expect(tried({ largest: 1024 })).toEqual([false, true, 1]);
      expect(tried({ complete: false })).toEqual([false, true, 1]);
      expect(tried({ full: true })).toEqual([true, true, 1]);
      console.error = said;
    });

    test("v0_42_2 a driver that refuses a shader, or no real card, leaves it to the 2D canvas", () => {
      const refusing = card();
      refusing.say.linked = false;
      const said = console.error;
      console.error = () => undefined;
      const gpu = new GpuPainter(refusing.canvas, refusing.gl, () => undefined);
      expect(gpu.ready).toBe(false);
      console.error = said;
      gpu.dispose();

      const made = (renderer: string) => {
        const c = card(renderer);
        const before = Object.getOwnPropertyDescriptor(globalThis, "document");
        Object.defineProperty(globalThis, "document", { value: { createElement: () => c.canvas }, configurable: true });
        const it = GpuPainter.create(() => undefined);
        if (before) Object.defineProperty(globalThis, "document", before);
        else Reflect.deleteProperty(globalThis, "document");
        it?.dispose();
        return it !== null;
      };
      expect(made("ANGLE (AMD, AMD Radeon(TM) 610M Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(true);
      expect(made("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)")).toBe(false);
      expect(made("ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(false);
    });
  });
});
