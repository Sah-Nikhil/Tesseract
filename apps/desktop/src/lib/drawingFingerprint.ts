// v0.39 fix round 3 (review r2 F18): the drawing fingerprint, as the browser mock computes it.
//
// Rust's `drawing::drawing_fingerprint` decides when a drawing needs a new picture. The app never
// computes it in TypeScript — Rust answers `drawing_picture_source` — but the browser mock
// (`src/mock/tauri.ts`) must decide the same way, or the visual tests exercise behaviour the real
// app doesn't have (a colour-only edit that keeps an old reading, a whole-drawing move that asks
// for a new picture). This mirrors Rust's normalisation, and `drawingFingerprint.test.ts` runs
// the shared corpus `src-tauri/fixtures/drawings/fingerprint-equivalence.json` through it, the same
// cases Rust's tests run.
//
// Kept: for live elements, type; position relative to the top-left of everything live and size,
// both on a 4 px grid; `points` on the same grid; angle in whole degrees; text (`originalText`,
// else `text`); stroke and fill colour, fill style, stroke width and style, opacity (a missing
// field means Excalidraw's default); an image's `fileId` and whether its photo is stored; a
// frame's name. Sorted, so z-order is no change. The hash differs from Rust's (it only has to
// agree on same/different).

import { contentHash } from "./phoneEdits";

const GRID_PX = 4;

/** Rust's `f64::round`: halves away from zero (JavaScript's `Math.round` rounds -2.5 to -2). */
function roundAway(v: number): number {
  const r = Math.sign(v) * Math.round(Math.abs(v));
  return r === 0 ? 0 : r; // never -0
}

function onGrid(px: number): number {
  const steady = roundAway(px * 1e6) / 1e6;
  return roundAway(steady / GRID_PX);
}

type El = Record<string, unknown>;
const num = (el: El, key: string, dflt = 0) => (typeof el[key] === "number" ? el[key] : dflt);
const str = (el: El, key: string, dflt: string) => (typeof el[key] === "string" ? el[key] : dflt);
const optStr = (el: El, key: string) => (typeof el[key] === "string" ? el[key] : null);

function pointsOf(el: El): [number, number][] | null {
  if (!Array.isArray(el.points)) return null;
  return (el.points as unknown[]).map((p) => {
    const a = Array.isArray(p) ? (p as unknown[]) : [];
    const x = typeof a[0] === "number" ? a[0] : 0;
    const y = typeof a[1] === "number" ? a[1] : 0;
    return [onGrid(x), onGrid(y)];
  });
}

function topLeft(live: El[]): [number, number] {
  let minX = Infinity;
  let minY = Infinity;
  for (const el of live) {
    const x = num(el, "x");
    const y = num(el, "y");
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    if (Array.isArray(el.points)) {
      for (const p of el.points as unknown[]) {
        const a = Array.isArray(p) ? (p as unknown[]) : [];
        if (typeof a[0] === "number" && typeof a[1] === "number") {
          minX = Math.min(minX, x + a[0]);
          minY = Math.min(minY, y + a[1]);
        }
      }
    }
  }
  return [Number.isFinite(minX) ? minX : 0, Number.isFinite(minY) ? minY : 0];
}

/** The fingerprint of a stored scene, or null when nothing is live (no picture to read). */
export function drawingFingerprint(content: string | null, storedFiles: ReadonlySet<string>): string | null {
  let els: unknown;
  try {
    els = content ? JSON.parse(content) : null;
  } catch {
    return null;
  }
  if (!Array.isArray(els)) return null;
  const live = (els as unknown[]).filter(
    (e): e is El => typeof e === "object" && e !== null && !Array.isArray(e) && (e as El).isDeleted !== true,
  );
  if (live.length === 0) return null;
  const [left, top] = topLeft(live);
  const canon = live.map((el) => {
    const type = optStr(el, "type");
    const fileId = optStr(el, "fileId");
    return JSON.stringify([
      type,
      onGrid(num(el, "x") - left),
      onGrid(num(el, "y") - top),
      onGrid(num(el, "width")),
      onGrid(num(el, "height")),
      pointsOf(el),
      roundAway((num(el, "angle") * 180) / Math.PI),
      optStr(el, "originalText") ?? optStr(el, "text"),
      str(el, "strokeColor", "#1e1e1e"),
      str(el, "backgroundColor", "transparent"),
      str(el, "fillStyle", "solid"),
      num(el, "strokeWidth", 2),
      str(el, "strokeStyle", "solid"),
      num(el, "opacity", 100),
      fileId,
      type === "image" && fileId !== null ? storedFiles.has(fileId) : null,
      optStr(el, "name"),
    ]);
  });
  canon.sort();
  return contentHash(canon.join("\n") + "\n");
}
