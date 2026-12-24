import { hash01, type Vec3 } from "./geometry";
import type { GraphModel } from "./model";

/** Where the Relationships grouping puts linked Objects, by key. */
export type Settled = Map<string, Vec3>;

/** Which Objects are linked to which. Two snapshots with the same answer share one arrangement. */
export function linkSignature(model: GraphModel): string {
  const pairs = new Set<string>();
  for (const e of model.edges) {
    if (e.kind !== "link") continue;
    const [a, b] = [model.nodes[e.from].key, model.nodes[e.to].key];
    pairs.add(a < b ? `${a} ${b}` : `${b} ${a}`);
  }
  return [...pairs].sort().join("\n");
}

/**
 * Lets linked Objects pull together and everything push apart, for a fixed number of rounds, then
 * stops for good. Only stored Relationships pull. The start positions come from the keys (or from
 * the previous arrangement), so the same Vault always settles the same way.
 *
 * A generator, so the caller can spread the work over frames; it yields between rounds.
 */
export function* settleLinks(model: GraphModel, previous?: Settled): Generator<void, Settled> {
  const linked = model.nodes
    .map((_, i) => i)
    .filter((i) => model.nodes[i].linked > 0)
    .sort((a, b) => (model.nodes[a].key < model.nodes[b].key ? -1 : 1));
  const n = linked.length;
  if (!n) return new Map();
  const slot = new Map(linked.map((node, i) => [node, i]));
  const links = [
    ...new Set(
      model.edges
        .filter((e) => e.kind === "link")
        .map((e) => [slot.get(e.from)!, slot.get(e.to)!])
        .map(([a, b]) => Math.min(a, b) * n + Math.max(a, b)),
    ),
  ]
    .sort((a, b) => a - b)
    .map((pair) => [Math.floor(pair / n), pair % n]);

  const degree = linked.map((i) => model.nodes[i].linked);
  const spread = 26 * Math.cbrt(n);
  const pos = new Float64Array(n * 3);
  const vel = new Float64Array(n * 3);
  let warm = 0;
  linked.forEach((node, i) => {
    const key = model.nodes[node].key;
    const old = previous?.get(key);
    if (old) warm++;
    const y = hash01(key, 1) * 2 - 1;
    const turn = hash01(key, 2) * Math.PI * 2;
    const out = Math.cbrt(hash01(key, 3));
    const flat = Math.sqrt(1 - y * y);
    const at = old ?? [Math.cos(turn) * flat * out, y * out, Math.sin(turn) * flat * out];
    for (let a = 0; a < 3; a++) pos[i * 3 + a] = at[a] * spread;
  });

  const rounds = n > 3000 ? 70 : n > 700 ? 130 : 220;
  let heat = warm > n / 2 ? 0.25 : 1;
  const cooling = Math.pow(0.004 / heat, 1 / rounds);
  const reach = 90;
  const push = (i: number, j: number) => {
    const dx = pos[i * 3] - pos[j * 3];
    const dy = pos[i * 3 + 1] - pos[j * 3 + 1];
    const dz = pos[i * 3 + 2] - pos[j * 3 + 2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > reach * reach) return;
    const force = (heat * 150) / Math.max(d2, 16);
    vel[i * 3] += dx * force;
    vel[i * 3 + 1] += dy * force;
    vel[i * 3 + 2] += dz * force;
    vel[j * 3] -= dx * force;
    vel[j * 3 + 1] -= dy * force;
    vel[j * 3 + 2] -= dz * force;
  };

  for (let round = 0; round < rounds; round++) {
    if (n <= 700) {
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) push(i, j);
    } else {
      // Large Vaults only push against what is near: Objects sorted into cubes of space.
      const cell = 45;
      const cells = new Map<number, number[]>();
      const id = (x: number, y: number, z: number) => (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);
      const at = (i: number, a: number) => Math.floor(pos[i * 3 + a] / cell);
      for (let i = 0; i < n; i++) {
        const c = id(at(i, 0), at(i, 1), at(i, 2));
        const list = cells.get(c);
        if (list) list.push(i);
        else cells.set(c, [i]);
      }
      for (let i = 0; i < n; i++) {
        for (let x = -1; x <= 1; x++)
          for (let y = -1; y <= 1; y++)
            for (let z = -1; z <= 1; z++) {
              const near = cells.get(id(at(i, 0) + x, at(i, 1) + y, at(i, 2) + z));
              if (near) for (const j of near) if (j > i) push(i, j);
            }
        if (i % 1000 === 999) yield;
      }
    }
    for (const [i, j] of links) {
      const d = [0, 1, 2].map((a) => pos[j * 3 + a] - pos[i * 3 + a]);
      const length = Math.hypot(d[0], d[1], d[2]) || 1;
      const pull = ((length - 24) / length) * heat * (0.75 / Math.min(degree[i], degree[j]) + 0.06);
      const share = degree[i] / (degree[i] + degree[j]);
      for (let a = 0; a < 3; a++) {
        vel[i * 3 + a] += d[a] * pull * (1 - share);
        vel[j * 3 + a] -= d[a] * pull * share;
      }
    }
    for (let k = 0; k < n * 3; k++) {
      vel[k] = (vel[k] - pos[k] * heat * 0.035) * 0.6;
      pos[k] += Math.max(-24, Math.min(24, vel[k]));
    }
    heat *= cooling;
    yield;
  }

  const middle = [0, 0, 0];
  for (let k = 0; k < n * 3; k++) middle[k % 3] += pos[k] / n;
  const reachOf = linked.map((_, i) =>
    Math.hypot(pos[i * 3] - middle[0], pos[i * 3 + 1] - middle[1], pos[i * 3 + 2] - middle[2]),
  );
  // Sized by all but the furthest few, so one stray pair can't shrink every cluster.
  const size = [...reachOf].sort((a, b) => a - b)[Math.floor((n - 1) * 0.96)] || 1;
  return new Map(
    linked.map((node, i) => {
      const far = reachOf[i] / size;
      const scale = (0.86 / size) * (far > 1.1 ? 1.1 / far : 1);
      return [
        model.nodes[node].key,
        [0, 1, 2].map((a) => (pos[i * 3 + a] - middle[a]) * scale) as Vec3,
      ];
    }),
  );
}
