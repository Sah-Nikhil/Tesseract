import type { GraphGrouping } from "./contract";
import { FAN_REACH, FAN_TWIST, HUB_OFFSET, fanPoint, hash01, smooth, type Vec3 } from "./geometry";
import { peerOf, type GraphModel } from "./model";

export type HomeLayout = {
  /** x, y, z per node. */
  home: Float32Array;
  /** How strongly each edge shows with nothing focused, 0 to 1. */
  rest: Float32Array;
  /** 1 for a container that this grouping leaves out until it is asked for. */
  hidden: Uint8Array;
  /** Per container, how full its fan is, 0 to 1. See `fanControls`. */
  sweep: Float32Array;
};

/** The one container each Object is drawn under. -1 when the Vault doesn't say where it is. */
export function homeHub(model: GraphModel, node: number, grouping: GraphGrouping): number {
  const placed = model.placedOn[node];
  const filed = model.filedIn[node];
  if (grouping === "collections") return filed !== -1 ? filed : placed;
  if (placed !== -1 && model.nodes[placed].kind === "canvas") return placed;
  return filed !== -1 ? filed : placed;
}

/** A fan of three or four curves already wants half the swing of a full one. */
const sweepOf = (reach: number) => smooth(0.25 + reach / FAN_REACH);

/** `count` angles from the top of a fan to the bottom, widening until the fan is full. */
export function fanAngles(count: number, step: number): number[] {
  const half = Math.min(FAN_REACH, ((count - 1) * step) / 2);
  return Array.from({ length: count }, (_, i) => (count === 1 ? 0 : half - (2 * half * i) / (count - 1)));
}

type Slot = { theta: number; column: number };

/** Splits a group into side-by-side columns once one arc would be too crowded to read. */
function fanSlots(count: number, perColumn: number, step: number): { slots: Slot[]; columns: number } {
  const columns = Math.max(1, Math.ceil(count / perColumn));
  const slots: Slot[] = [];
  for (let column = 0; column < columns; column++) {
    const size = Math.floor(((column + 1) * count) / columns) - Math.floor((column * count) / columns);
    for (const theta of fanAngles(size, step)) slots.push({ theta, column });
  }
  return { slots, columns };
}

/** Overview and Collections: each container's members on their own arc of the globe. */
export function globeLayout(model: GraphModel, grouping: GraphGrouping): HomeLayout {
  const { nodes, edges, rank } = model;
  const home = new Float32Array(nodes.length * 3);
  const rest = new Float32Array(edges.length);
  const sweep = new Float32Array(nodes.length);
  const hubOf = nodes.map((_, i) => homeHub(model, i, grouping));

  const isHub = nodes.map((n) => n.kind === "inbox" || n.kind === "collection");
  for (const hub of hubOf) if (hub !== -1) isHub[hub] = true;

  const members = new Map<number, number[]>();
  nodes.forEach((_, i) => {
    const group = isHub[i] ? i : hubOf[i];
    const list = members.get(group) ?? [];
    if (!isHub[i]) list.push(i);
    members.set(group, list);
  });
  // Containers keep their sector while Objects come and go: the order never depends on counts.
  const order = { inbox: 0, canvas: 1, object: 1, collection: 2 };
  const groups = [...members].sort(
    ([a], [b]) =>
      (a === -1 ? 3 : order[nodes[a].kind]) - (b === -1 ? 3 : order[nodes[b].kind]) ||
      rank[a] - rank[b],
  );
  const weight = (count: number) => 1 + Math.sqrt(count) * 0.55;
  const total = groups.reduce((sum, [, list]) => sum + weight(list.length), 0);

  let turned = 0;
  groups.forEach(([hub, list], nth) => {
    const width = (Math.PI * 2 * weight(list.length)) / total;
    const azimuth = turned + (groups.length === 1 ? 0 : width / 2);
    turned += width;
    list.sort((a, b) => rank[a] - rank[b]);
    const { slots, columns } = fanSlots(list.length, 54, 0.22);
    const gap = Math.min(0.3, (width * 0.82) / columns);
    const reach = slots.reduce((far, s) => Math.max(far, s.theta), 0);
    // Small groups drift up or down the globe, or they would all queue along its equator.
    const drift = (((nth * 0.618034 + 0.5) % 1) * 2 - 1) * (FAN_REACH - reach) * 0.7;
    list.forEach((node, i) => {
      const { theta, column } = slots[i];
      const depth = 0.93 + 0.07 * hash01(nodes[node].key);
      const at = fanPoint(
        azimuth + (column - (columns - 1) / 2) * gap,
        theta + drift,
        depth,
        FAN_TWIST * (reach / FAN_REACH),
      );
      home.set(at, node * 3);
    });
    if (hub !== -1) {
      sweep[hub] = sweepOf(reach);
      const lift = Math.sin(drift * 0.45);
      const out = Math.sqrt(1 - lift * lift) * 1.02;
      home.set(
        [Math.cos(azimuth + HUB_OFFSET) * out, lift, Math.sin(azimuth + HUB_OFFSET) * out],
        hub * 3,
      );
    }
  });

  edges.forEach((edge, i) => {
    if (edge.kind === "link") rest[i] = 0.42;
    else rest[i] = hubOf[edge.to] === edge.from ? 1 : 0;
  });
  return { home, rest, hidden: new Uint8Array(nodes.length), sweep };
}

/** Relationships: linked Objects where `settled` left them, the rest scattered on a shell. */
export function linkedLayout(model: GraphModel, settled: Map<string, Vec3>): HomeLayout {
  const { nodes, edges } = model;
  const home = new Float32Array(nodes.length * 3);
  const hidden = new Uint8Array(nodes.length);
  const loose: number[] = [];
  nodes.forEach((n, i) => {
    const at = settled.get(n.key);
    if (at) home.set(at, i * 3);
    else {
      loose.push(i);
      if (n.kind === "inbox" || n.kind === "collection") hidden[i] = 1;
    }
  });
  // Ordered by a hash of the key, so a new capture slots in without a visible pattern.
  loose.sort((a, b) => hash01(nodes[a].key) - hash01(nodes[b].key) || model.rank[a] - model.rank[b]);
  loose.forEach((node, i) => {
    const y = 1 - (2 * (i + 0.5)) / loose.length;
    const out = Math.sqrt(1 - y * y);
    const turn = i * Math.PI * (3 - Math.sqrt(5));
    const radius = 1 + 0.06 * hash01(nodes[node].key, 7);
    home.set([Math.cos(turn) * out * radius, y * radius, Math.sin(turn) * out * radius], node * 3);
  });
  return {
    home,
    rest: Float32Array.from(edges, (e) => (e.kind === "link" ? 1 : 0)),
    hidden,
    sweep: new Float32Array(nodes.length).fill(0.5),
  };
}

export type FocusLayout = {
  /** Where everything goes while this node is focused; only its neighbours leave home. */
  target: Float32Array;
  /** Neighbours in fan order, top to bottom. */
  fan: number[];
  /** The Canvas and Collection the focused Object is in. They stay where they are. */
  places: number[];
  centre: Vec3;
  /** Which way round the globe the fan opens. */
  azimuth: number;
  /** The middle of the fan and its hub, which the view turns about. */
  pivot: Vec3;
  sweep: number;
};

/** Unfolds a node's members and linked Objects into one fan. The node itself does not move. */
export function focusLayout(model: GraphModel, home: Float32Array, node: number, local: boolean): FocusLayout {
  const target = home.slice();
  // Among settled clusters the containers have no place of their own, so there is nothing to show.
  const homes = [...new Set([model.placedOn[node], model.filedIn[node]])].filter((i) => i !== -1);
  const places = local ? [] : homes;
  const members = new Set<number>();
  const peers = new Set<number>();
  for (const e of model.edgesOf[node]) {
    const edge = model.edges[e];
    const peer = peerOf(edge, node);
    if (places.includes(peer) || (local && edge.kind !== "link" && edge.to === node)) continue;
    (edge.kind === "link" ? peers : members).add(peer);
  }
  for (const m of members) peers.delete(m);
  const byRank = (a: number, b: number) => model.rank[a] - model.rank[b];
  const fan = [...[...members].sort(byRank), ...[...peers].sort(byRank)];

  const [x, y, z] = [home[node * 3], home[node * 3 + 1], home[node * 3 + 2]];
  const facing =
    Math.hypot(x, z) > 0.05 ? Math.atan2(z, x) : hash01(model.nodes[node].key) * Math.PI * 2;
  // On the globe a fan shares the globe's centre. In a settled cluster it opens beside its Object.
  const radius = local ? 0.66 : 1.06;
  const centre: Vec3 = local
    ? [x - Math.cos(facing) * radius, y, z - Math.sin(facing) * radius]
    : [0, 0, 0];
  const azimuth = facing - HUB_OFFSET;
  const { slots, columns } = fanSlots(fan.length, 150, 0.17);
  const reach = slots.reduce((far, s) => Math.max(far, s.theta), 0);
  const gap = Math.min(0.09, 1.1 / columns);
  fan.forEach((peer, i) => {
    const { theta, column } = slots[i];
    const at = fanPoint(
      azimuth + (column - (columns - 1) / 2) * gap,
      theta,
      radius,
      FAN_TWIST * radius * (reach / FAN_REACH),
    );
    target.set([at[0] + centre[0], at[1] + centre[1], at[2] + centre[2]], peer * 3);
  });
  const pivot: Vec3 = fan.length
    ? [
        centre[0] + Math.cos(azimuth) * radius * 0.5,
        centre[1],
        centre[2] + Math.sin(azimuth) * radius * 0.5,
      ]
    : [x * 0.5, y * 0.5, z * 0.5];
  return { target, fan, places, centre, azimuth, pivot, sweep: sweepOf(reach) };
}
