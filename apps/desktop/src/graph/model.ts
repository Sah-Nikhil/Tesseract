import type { VaultGraph } from "../lib/api";

/**
 * The Vault snapshot as points and lines, addressed by number so a frame can run over typed arrays.
 * Every line here is a stored fact: where an Object sits, which Collection it is filed in, or one
 * Relationship row. Nothing is inferred.
 */
export type GraphNode = {
  key: string;
  label: string;
  /** `canvas` is an Object that hosts a Custom Canvas; it is still that one Object's point. */
  kind: "inbox" | "collection" | "canvas" | "object";
  /** Objects on this Canvas or filed in this Collection. */
  count: number;
  /** Distinct Objects that link to this one. */
  incoming: number;
  /** Distinct Objects linked in either direction. */
  linked: number;
};

export type GraphEdge = {
  key: string;
  /** The container for `placed` and `filed`; the Relationship's source for `link`. */
  from: number;
  to: number;
  kind: "placed" | "filed" | "link";
  /** Separates several Relationships between the same two Objects: 0, 1, -1, 2, … */
  lane: number;
};

export type GraphModel = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  indexOf: Map<string, number>;
  /** Edge numbers touching each node. */
  edgesOf: number[][];
  /** The surface an Object sits on, and the Collection it is filed in, or -1. */
  placedOn: Int32Array;
  filedIn: Int32Array;
  /** Reading order: by label, then by key, so equal names never swap places. */
  rank: Int32Array;
};

/** The same order as the panel's lists (`lib/graphIndex.ts`), so a fan reads like the list beside it. */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function indexGraph(graph: VaultGraph): GraphModel {
  const nodes: GraphNode[] = [];
  const indexOf = new Map<string, number>();
  const add = (key: string, label: string, kind: GraphNode["kind"]) => {
    if (indexOf.has(key)) return;
    indexOf.set(key, nodes.length);
    nodes.push({ key, label, kind, count: 0, incoming: 0, linked: 0 });
  };

  if (graph.inboxId !== null) add("inbox", "Inbox", "inbox");
  for (const c of graph.collections) add(`collection:${c.id}`, c.name, "collection");
  for (const o of graph.objects) {
    add(`object:${o.id}`, o.label, o.hostedCanvasId === null ? "object" : "canvas");
  }

  const surface = new Map<string, number>();
  for (const o of graph.objects) {
    const at = indexOf.get(`object:${o.id}`);
    if (o.hostedCanvasId !== null && at !== undefined) surface.set(o.hostedCanvasId, at);
  }
  const inbox = indexOf.get("inbox");
  if (graph.inboxId !== null && inbox !== undefined) surface.set(graph.inboxId, inbox);

  const edges: GraphEdge[] = [];
  const edgesOf: number[][] = nodes.map(() => []);
  const connect = (edge: GraphEdge) => {
    edgesOf[edge.from].push(edges.length);
    edgesOf[edge.to].push(edges.length);
    edges.push(edge);
  };

  const placedOn = new Int32Array(nodes.length).fill(-1);
  const filedIn = new Int32Array(nodes.length).fill(-1);
  for (const o of graph.objects) {
    const at = indexOf.get(`object:${o.id}`);
    if (at === undefined) continue;
    const canvas = o.canvasId === null ? undefined : surface.get(o.canvasId);
    if (canvas !== undefined && canvas !== at && placedOn[at] === -1) {
      placedOn[at] = canvas;
      nodes[canvas].count++;
      connect({ key: `placed:${o.id}`, from: canvas, to: at, kind: "placed", lane: 0 });
    }
    const collection =
      o.primaryCollectionId === null ? undefined : indexOf.get(`collection:${o.primaryCollectionId}`);
    if (collection !== undefined && filedIn[at] === -1) {
      filedIn[at] = collection;
      nodes[collection].count++;
      connect({ key: `filed:${o.id}`, from: collection, to: at, kind: "filed", lane: 0 });
    }
  }

  const incoming = nodes.map(() => new Set<number>());
  const linked = nodes.map(() => new Set<number>());
  const lanes = new Map<string, number>();
  for (const r of [...graph.relationships].sort((a, b) => compare(a.id, b.id))) {
    const from = indexOf.get(`object:${r.fromObjectId}`);
    const to = indexOf.get(`object:${r.toObjectId}`);
    if (from === undefined || to === undefined || from === to) continue;
    const pair = `${Math.min(from, to)}:${Math.max(from, to)}`;
    const nth = lanes.get(pair) ?? 0;
    lanes.set(pair, nth + 1);
    const lane = nth % 2 === 1 ? (nth + 1) / 2 : -nth / 2;
    connect({ key: `link:${r.id}`, from, to, kind: "link", lane: lane === 0 ? 0 : lane });
    incoming[to].add(from);
    linked[to].add(from);
    linked[from].add(to);
  }
  nodes.forEach((n, i) => {
    n.incoming = incoming[i].size;
    n.linked = linked[i].size;
  });

  const rank = new Int32Array(nodes.length);
  nodes
    .map((_, i) => i)
    .sort((a, b) => collator.compare(nodes[a].label, nodes[b].label) || compare(nodes[a].key, nodes[b].key))
    .forEach((node, place) => (rank[node] = place));

  return { nodes, edges, indexOf, edgesOf, placedOn, filedIn, rank };
}

/** The other end of an edge. */
export const peerOf = (edge: GraphEdge, node: number) => (edge.from === node ? edge.to : edge.from);
