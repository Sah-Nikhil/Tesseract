import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { InboxTie } from "@tesseract/shared";
import { steppedZoom, worldToClient, zoomDetail, type Point, type Rect, type View } from "../lib/canvasView";
import { MAX_LINES, isPending, outermost, type Picked, type Place, type Touch } from "../lib/ties";
import { endsFor, inLanes, pillSpot, routeTie, shorten, svgPath, visiblePart, wordSpot, type End } from "../lib/tieRoute";
import { nameRects, type NameFit } from "../lib/boxNames";
import { textEm } from "../lib/textWidth";
import type { CanvasSurfaceHandle } from "./CanvasSurface";
import TiePanel from "./TiePanel";
import TieRow from "./TieRow";
import "./ties.css";

/** The panel's width with its margins (`.tie-panel`), in px. */
export const PANEL_W = 344;
const PANEL_TOP = 56;
const ARROW = 8;
const DOT = 3.5;
const WORD_H = 16;
const MARK = 20;
const DOOR_H = 30;

type Line = { touches: { t: Touch; n: number }[]; from: End; to: End; world: Point[] };
type Door = { line: Line | null; x: number; y: number; angle: number; tied: boolean };

const mix = (line: Line) => {
  const ts = line.touches.map((x) => x.t);
  const rank = { weak: 0, medium: 1, strong: 2 };
  return {
    strength: ts.reduce((m, t) => (rank[t.strength] > rank[m] ? t.strength : m), ts[0].strength),
    direction: ts.every((t) => t.direction === ts[0].direction) ? ts[0].direction : ("both" as const),
    pending: ts.some(isPending),
    word: ts[0].kinds[0],
    numbers: line.touches.map((x) => x.n).join(" "),
  };
};
const overlaps = (a: Rect, b: Rect, slack = 0) =>
  a.x < b.x + b.w - slack && b.x < a.x + a.w - slack && a.y < b.y + b.h - slack && b.y < a.y + a.h - slack;
const between = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 });
const middle = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * v0.44: the lines of what is picked, the numbers at their ends, and the panel. It lies over the
 * canvas in screen px, so a stroke and a word keep their size at every zoom.
 */
export default function TieLayer({
  surface,
  place,
  picked,
  touches,
  why,
  names: fits,
  side,
  hidden,
  titleOf,
  textOf,
  ask,
  takeFocus,
  onPick,
  onApprove,
  onRemove,
}: {
  surface: React.RefObject<CanvasSurfaceHandle | null>;
  place: Place;
  picked: Picked;
  touches: Touch[];
  /** What is written under each bright box's name: lines keep clear of it. */
  why: ReadonlyMap<string, string>;
  names: ReadonlyMap<string, NameFit>;
  side: "left" | "right";
  /** No lines while something is being dragged. */
  hidden: boolean;
  titleOf: (card: string) => string;
  textOf: (card: string) => string;
  /** v0.48: the boxes the picked card could go into. */
  ask?: React.ReactNode;
  /** v0.49: the panel was opened by a question, not by a click on the card. */
  takeFocus?: boolean;
  onPick: (p: Picked | null) => void;
  onApprove: (ties: InboxTie[]) => void;
  onRemove: (ties: InboxTie[]) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [panelH, setPanelH] = useState(0);
  const [hot, setHot] = useState<string | null>(null);
  /** The small card at a line, and where the pointer met the line. */
  const [card, setCard] = useState<{ key: string; x: number; y: number } | null>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The canvas moves in the pointer's own frame and React draws a moment later. Until it has, the
  // whole layer is carried along, so a line never lags behind its boxes.
  const drawn = useRef(view);
  useLayoutEffect(() => {
    drawn.current = view;
    if (root.current) root.current.style.transform = "";
  }, [view]);
  useEffect(
    () =>
      surface.current?.subscribeView((v) => {
        const d = drawn.current;
        const k = v.zoom / d.zoom;
        if (root.current) root.current.style.transform = `translate(${v.x - d.x * k}px, ${v.y - d.y * k}px) scale(${k})`;
        setView({ ...v });
      }),
    [surface],
  );
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => () => void (leaving.current && clearTimeout(leaving.current)), []);

  const stay = () => {
    if (leaving.current) clearTimeout(leaving.current);
  };
  const point = (key: string, e: React.PointerEvent) => {
    stay();
    setHot(key);
    const r = root.current?.getBoundingClientRect();
    if (card?.key !== key) setCard({ key, x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) });
  };
  const leave = () => {
    stay();
    // Long enough to cross from the line to the card beside it.
    leaving.current = setTimeout(() => {
      setHot(null);
      setCard(null);
    }, 260);
  };

  const detail = zoomDetail(steppedZoom(view.zoom));
  // Names keep their size on screen, so in world px they change with the zoom: in coarse steps.
  const coarse = 1.2 ** Math.round(Math.log(view.zoom) / Math.log(1.2));
  const names = useMemo(() => nameRects(place, detail, coarse, why, fits), [place, detail, coarse, why, fits]);
  const lines = useMemo(() => {
    const out = new Map<string, Line>();
    touches.slice(0, MAX_LINES).forEach((t, i) => {
      const ends = endsFor(place, detail, picked, t);
      if (!ends) return;
      const key = ends[1].key;
      const line = out.get(key);
      if (line) {
        line.touches.push({ t, n: i + 1 });
        return;
      }
      // Without a line the row in the panel still says it.
      const world = routeTie(place, detail, names, ...ends);
      if (world) out.set(key, { touches: [{ t, n: i + 1 }], from: ends[0], to: ends[1], world });
    });
    return [...out.values()];
  }, [place, picked, touches, detail, names]);
  const home = outermost(place, picked.kind === "card" ? (place.cards.get(picked.id)?.box ?? null) : picked.id);

  const nameOf = (t: Touch) => (t.card ? titleOf(t.card) : (place.boxes.get(t.box ?? "")?.name ?? ""));
  const inset = side === "left" ? { left: PANEL_W, right: 0 } : { left: 0, right: PANEL_W };
  const show = useCallback(
    (r: Rect, isCard: boolean) =>
      surface.current?.showRects([r], {
        maxZoom: isCard ? Math.max(0.8, Math.min(1, surface.current.getView().zoom)) : 0.9,
        inset: side === "left" ? { left: PANEL_W, right: 0 } : { left: 0, right: PANEL_W },
      }),
    [surface, side],
  );
  const go = (t: Touch) => {
    const r = t.card ? place.cards.get(t.card) : place.boxes.get(t.box ?? "");
    if (r) show(r, !!t.card);
  };

  const panel: Rect = { x: side === "left" ? 0 : size.w - PANEL_W + 6, y: 0, w: PANEL_W - 6, h: PANEL_TOP + panelH + 10 };
  const onScreen = (r: Rect): Rect => ({ ...worldToClient(view, r.x, r.y), w: r.w * view.zoom, h: r.h * view.zoom });
  const isIn = (p: Point, r: Rect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  const clear = (p: Point) => p.x > 14 && p.x < size.w - 14 && p.y > 50 && p.y < size.h - 52 && !isIn(p, panel);
  /** Where the way to something off screen leaves the window. */
  const doorTo = (r: Rect): Omit<Door, "line"> => {
    const [l, right] = [inset.left, size.w - inset.right];
    const c = { x: (l + right) / 2, y: size.h / 2 };
    const m = middle(r);
    const d = { x: m.x - c.x, y: m.y - c.y };
    const k = Math.min(
      Math.abs(d.x) > 1 ? ((right - l) / 2 - 16) / Math.abs(d.x) : Infinity,
      Math.abs(d.y) > 1 ? (size.h / 2 - 60) / Math.abs(d.y) : Infinity,
      1,
    );
    return { x: c.x + d.x * k, y: c.y + d.y * k, angle: Math.atan2(d.y, d.x), tied: false };
  };

  const strokes: { line: Line; path: Point[]; ends: "both" | "start" | "none"; spot: Point | null; w: number }[] = [];
  const marks: { line: Line; r: Rect; fromLeft: boolean }[] = [];
  const doors: Door[] = [];
  const source = lines[0] ? onScreen(lines[0].from) : null;
  // The picked box fills the window: a line would start behind the reader, so its edge names the way.
  const inside = !!source && picked.kind === "box" && source.w * source.h > size.w * size.h * 0.4;
  if (!hidden && size.w > 0) {
    const bright: Rect[] = [];
    for (const l of lines) for (const e of [l.from, l.to]) bright.push(onScreen(e));
    // Between two outer boxes the layout leaves 56 px, between two cards 20.
    const room = Math.max(9, (detail === "boxes" || detail === "inner" ? 46 : 16) * view.zoom);
    const lanes = inLanes(lines.map((l) => l.world.map((p) => worldToClient(view, p.x, p.y))), 6, room);
    /** The word goes on the longest free piece; never on another line, a bright thing or a word. */
    const wordOn = (path: Point[], line: Line, i: number): { spot: Point | null; w: number } => {
      const w = textEm(mix(line).word, "ui") * 12 + 12;
      const spot = wordSpot(path, w, WORD_H);
      if (!spot || !clear(spot)) return { spot: null, w };
      const box = { x: spot.x - w / 2, y: spot.y - WORD_H / 2, w, h: WORD_H };
      const hits =
        bright.some((b) => overlaps(box, b, 4)) ||
        strokes.some((s) => s.spot && overlaps(box, { x: s.spot.x - s.w / 2, y: s.spot.y - WORD_H / 2, w: s.w, h: WORD_H })) ||
        lanes.some((l, k) => k !== i && l.some((b, j) => j > 0 && overlaps(box, between(l[j - 1], b))));
      return { spot: hits ? null : spot, w };
    };
    for (const [i, line] of lines.entries()) {
      const path = lanes[i];
      const q = path[path.length - 1];
      const p = path[path.length - 2];
      if (inside || !clear(q)) {
        if (inside || !clear(path[0])) {
          doors.push({ line, ...doorTo(onScreen(line.to)) });
          continue;
        }
        const seen = visiblePart(path, clear).path;
        const at = seen[seen.length - 1];
        const m = middle(onScreen(line.to));
        doors.push({ line, x: at.x, y: at.y, angle: Math.atan2(m.y - at.y, m.x - at.x), tied: true });
        strokes.push({ line, path: seen, ends: "start", ...wordOn(seen, line, i) });
        continue;
      }
      // The number sits on the edge of what is tied, mostly inside it: the gap may be 16 px.
      const { numbers } = mix(line);
      const w = MARK + (numbers.length - 1) * 7;
      const across = Math.abs(q.x - p.x) > Math.abs(q.y - p.y);
      const out = line.to.card ? (across ? w : MARK) / 2 : across ? 6 : 1;
      const r = across
        ? { x: q.x > p.x ? q.x - out : q.x + out - w, y: q.y - MARK / 2, w, h: MARK }
        : { x: q.x - w / 2, y: q.y > p.y ? q.y - out : q.y + out - MARK, w, h: MARK };
      marks.push({ line, r, fromLeft: across && q.x > p.x });
      const cut = shorten(path, out);
      strokes.push({ line, path: cut, ends: "both", ...wordOn(cut, line, i) });
    }
    if (source && !overlaps(source, { x: 30, y: 30, w: size.w - 60, h: size.h - 60 })) doors.push({ line: null, ...doorTo(source) });
  }

  // Names at the edges never lie on each other, on a number, or on the panel.
  const taken: Rect[] = marks.map((m) => m.r);
  for (const l of lines) for (const e of [l.from, l.to]) if (e.card) taken.push(onScreen(e));
  for (const id of [...why.keys(), picked.id]) {
    const n = names.get(id);
    if (n) taken.push(onScreen(n));
  }
  const free = { x: inset.left + (side === "left" ? 4 : 16), y: 58, w: 0, h: Math.max(0, size.h - 116) };
  free.w = Math.max(0, size.w - free.x - inset.right - (side === "right" ? 4 : 16));
  const drawnLines = strokes.map((s) => ({ line: s.line, parts: s.path.slice(1).map((b, i) => between(s.path[i], b)) }));
  const chips = doors
    // The end of a line comes first: another pill can stand elsewhere.
    .sort((a, b) => Number(b.tied) - Number(a.tied) || a.y - b.y)
    .map((d) => {
      const name = d.line ? nameOf(d.line.touches[0].t) : `Back to ${picked.kind === "card" ? titleOf(picked.id) : (place.boxes.get(picked.id)?.name ?? "")}`;
      const extra = d.line ? 76 : 48;
      const w = Math.min(230, textEm(name, "ui") * 13 + 2) + extra;
      const others = drawnLines.filter((l) => l.line !== d.line).flatMap((l) => l.parts);
      const r = pillSpot(d, { w, h: DOOR_H, min: Math.min(w, extra + 60) }, free, taken, others);
      taken.push(r);
      return { d, name, r };
    });

  const isHot = (l: Line | null) => !!l && l.touches.some((x) => x.t.key === hot);
  const dim = (l: Line | null) => (hot && !isHot(l) ? " dim" : "");
  const open = card && lines.find((l) => l.touches.some((x) => x.t.key === card.key));
  const pointAt = (l: Line) => ({
    onPointerEnter: (e: React.PointerEvent) => point(l.touches[0].t.key, e),
    onPointerLeave: leave,
  });
  return (
    <>
      <div ref={root} className="tie-layer">
        <svg aria-hidden="true">
          {strokes.map(({ line, path, ends }) => {
            const { strength, direction } = mix(line);
            const back = [...path].reverse();
            const atEnd = ends === "both" && direction !== "in";
            // An arrowhead or a dot stands for the last few px of the line.
            // In a narrow gap the last piece is shorter than that, and then the line still meets it.
            const headOf = (p: Point[]) => Math.min(ARROW - 1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) - 1);
            let body = atEnd ? shorten(path, direction === "out" ? headOf(back) : 0) : path;
            if (direction === "in") body = shorten([...body].reverse(), headOf(path)).reverse();
            const tip = path[path.length - 1];
            return (
              <g key={line.to.key} className={strength + dim(line)}>
                <path className="hit" d={svgPath(path)} {...pointAt(line)} />
                <path className="stroke" d={svgPath(body)} />
                {direction === "out" && ends === "both" && <Head tip={tip} from={path[path.length - 2]} />}
                {direction === "in" && <Head tip={path[0]} from={path[1]} />}
                {direction === "both" && <circle cx={path[0].x} cy={path[0].y} r={DOT} />}
                {direction === "both" && ends === "both" && <circle cx={tip.x} cy={tip.y} r={DOT} />}
              </g>
            );
          })}
        </svg>
        {strokes.map(
          ({ line, spot, w }) =>
            spot && (
              <span key={line.to.key} className={"tie-word" + dim(line)} style={{ left: spot.x - w / 2, top: spot.y - WORD_H / 2, width: w }} {...pointAt(line)}>
                {mix(line).word}
              </span>
            ),
        )}
        {marks.map(({ line, r, fromLeft }) => {
          const { numbers, pending } = mix(line);
          return (
            <button
              key={line.to.key}
              type="button"
              tabIndex={-1}
              className={"tie-number on-line" + (pending ? " pending" : "") + (fromLeft ? " from-left" : "") + dim(line)}
              style={{ left: r.x, top: r.y, width: r.w }}
              aria-label={`${nameOf(line.touches[0].t)}${pending ? ", not approved yet" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                go(line.touches[0].t);
              }}
              {...pointAt(line)}
            >
              {numbers}
            </button>
          );
        })}
        {chips.map(({ d, name, r }) => (
          <button
            key={d.line?.to.key ?? "back"}
            type="button"
            tabIndex={-1}
            className={"tie-door" + dim(d.line)}
            style={{ left: r.x, top: r.y, width: r.w }}
            onClick={(e) => {
              e.stopPropagation();
              if (d.line) go(d.line.touches[0].t);
              else {
                const s = picked.kind === "card" ? place.cards.get(picked.id) : place.boxes.get(picked.id);
                if (s) show(s, picked.kind === "card");
              }
            }}
            onPointerEnter={() => d.line && setHot(d.line.touches[0].t.key)}
            onPointerLeave={() => setHot(null)}
          >
            {d.line && <span className={"tie-number" + (mix(d.line).pending ? " pending" : "")}>{mix(d.line).numbers}</span>}
            <span className="tie-door-name">{name}</span>
            <ArrowRight size={14} style={{ transform: `rotate(${d.angle}rad)` }} />
          </button>
        ))}
        {card && open && (
          <div
            className="tie-card"
            style={{
              left: Math.max(8, Math.min(size.w - 292, card.x + 12)),
              ...(card.y > size.h / 2 ? { bottom: size.h - card.y + 12 } : { top: card.y + 12 }),
            }}
            onPointerEnter={stay}
            onPointerLeave={leave}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {open.touches.map(({ t, n }) => (
              <TieRow key={t.key} touch={t} number={n} title={nameOf(t)} place={place} home={home} onGo={() => go(t)} onApprove={onApprove} onRemove={onRemove} />
            ))}
          </div>
        )}
      </div>
      <TiePanel
        key={picked.id}
        picked={picked}
        touches={touches}
        place={place}
        titleOf={titleOf}
        textOf={textOf}
        ask={ask}
        side={side}
        takeFocus={takeFocus}
        hot={hot}
        onHot={setHot}
        onGo={go}
        onPick={onPick}
        onApprove={onApprove}
        onRemove={onRemove}
        onSize={setPanelH}
      />
    </>
  );
}

function Head({ tip, from }: { tip: Point; from: Point }) {
  const angle = (Math.atan2(tip.y - from.y, tip.x - from.x) * 180) / Math.PI;
  return <polygon points={`0,0 ${-ARROW},-4.5 ${-ARROW},4.5`} transform={`translate(${tip.x} ${tip.y}) rotate(${angle})`} />;
}
