import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  clientToWorld as clientToWorldPure,
  DEFAULT_ZOOM_RANGE,
  zoomAtCursor,
} from "../lib/canvasView";
import "./canvas-surface.css";

/**
 * v0.17 Commit A: the pan/zoom/drag surface, extracted verbatim out of
 * `screens/Board.tsx` so a second Canvas (the Custom Canvas) can reuse it
 * instead of forking a 965-line component.
 *
 * The surface knows nothing about Collections, pinning, Sync, or Objects —
 * only ids and geometry. That is what makes it reusable. Everything
 * domain-shaped (which id is a note, which box is a Collection, what a drop
 * into a box means) stays in the screen that renders it.
 */

export type SurfaceCard = { id: string; x: number; y: number };
export type SurfaceBox = { id: string; x: number; y: number; w: number; h: number };
type Pos = { x: number; y: number };

type Drag =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
  | {
      kind: "card" | "box";
      id: string;
      el: HTMLElement | null;
      sx: number;
      sy: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
    }
  | null;

export interface CanvasSurfaceHandle {
  clientToWorld(cx: number, cy: number): Pos;
  worldCenter(): Pos;
  getView(): { x: number; y: number; zoom: number };
  setView(v: { x: number; y: number; zoom: number }): void;
  /**
   * Live box bounds, including an in-flight optimistic drag. The screen's own
   * hit-testing (drag-into-box, auto-file-on-create) reads this rather than the
   * `boxes` prop, so a box that has just been dragged — or server-side
   * auto-grown, v0.15.3 — hit-tests against where it actually is.
   */
  getBoxes(): SurfaceBox[];
  /**
   * Force a card's optimistic position. Card positions are seeded from `cards`
   * once and then owned by the surface (so an in-flight drag survives a
   * refetch), which means a screen that writes a *different* position to the DB
   * behind the surface's back — undo is the only case — has to say so.
   */
  setCardPosition(id: string, x: number, y: number): void;
  /**
   * v0.18.3: pan (at the current zoom) so a card sits in the middle of the
   * viewport, and flash it. The screen calls this when it has to point at a card
   * the user didn't just make — pasting a link that is already here being the
   * case it was added for. No-op for an id this surface isn't rendering.
   */
  revealCard(id: string): void;
}

export interface CanvasSurfaceProps {
  cards: SurfaceCard[];
  boxes?: SurfaceBox[];
  renderCard(id: string): React.ReactNode;
  renderBox?(id: string): React.ReactNode;

  onCardMoved(id: string, x: number, y: number, w: number, h: number): void;
  onBoxMoved?(id: string, x: number, y: number): void;
  onCardDoubleClick?(id: string, e: React.MouseEvent): void;
  onCardContextMenu?(id: string, e: React.MouseEvent): void;
  onBoxContextMenu?(id: string, e: React.MouseEvent): void;
  onSurfaceContextMenu?(e: React.MouseEvent): void;

  /** slot — inside `.board-toolbar` */
  toolbar?: React.ReactNode;
  /** slot — inside `.board-world`, above cards (v0.17.1's ink layer) */
  overlay?: React.ReactNode;
  /** slot — outside the transform (lightbox, context menus) */
  chrome?: React.ReactNode;
  /** default [0.2, 3] — the clamp the Inbox has always used */
  zoomRange?: [number, number];
  /** default 240 — the `.board-card` width, used only as a measurement fallback */
  cardWidth?: number;
}

const CanvasSurface = forwardRef<CanvasSurfaceHandle, CanvasSurfaceProps>(function CanvasSurface(
  {
    cards,
    boxes,
    renderCard,
    renderBox,
    onCardMoved,
    onBoxMoved,
    onCardDoubleClick,
    onCardContextMenu,
    onBoxContextMenu,
    onSurfaceContextMenu,
    toolbar,
    overlay,
    chrome,
    zoomRange = DEFAULT_ZOOM_RANGE,
    cardWidth = 240,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dragRef = useRef<Drag>(null);

  const [positions, setPositions] = useState<Map<string, Pos>>(new Map());
  const [boxPos, setBoxPos] = useState<Map<string, SurfaceBox>>(new Map());
  const [panning, setPanning] = useState(false);
  /** v0.18.3: the card `revealCard` is currently pointing at. */
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const boxPosRef = useRef(boxPos);
  boxPosRef.current = boxPos;

  // `revealCard` runs outside React's render (it's called through the imperative
  // handle), so it reads the live maps through refs rather than the closed-over
  // state, which would be a render stale.
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  // Callbacks are read through a ref inside the global pointer listeners, so the
  // listeners register once instead of on every parent render.
  const cbRef = useRef({ onCardMoved, onBoxMoved });
  cbRef.current = { onCardMoved, onBoxMoved };

  // Last position each card arrived with from the server, so a *server-side* move
  // can be told apart from a stale refetch. See the effect below.
  const lastPropPos = useRef<Map<string, Pos>>(new Map());

  /**
   * Reconcile server positions with local optimistic ones.
   *
   * This used to be seed-once ("merge new ids, never clobber"), which quietly
   * broke Sync: Sync's whole job is to re-grid cards into their Collection boxes,
   * and the client would never adopt any of it — the board looked unchanged until
   * the screen remounted. v0.15.3 hit the identical bug with box bounds and fixed
   * it by re-syncing from props every refetch, but cards can't do that blindly:
   * a plain overwrite would snap a just-dragged card back to its old spot in the
   * window between the drag ending and the position write landing.
   *
   * So adopt a prop position only when the PROP ITSELF changed since we last saw
   * it. A refetch that predates our write returns the old value (unchanged → keep
   * the optimistic one); once the write lands the value differs (→ adopt, which
   * agrees with what we already drew). Sync's move is a prop change we never
   * made → adopted.
   */
  useEffect(() => {
    const seen = lastPropPos.current;
    const d = dragRef.current;

    // Decide what to adopt BEFORE touching state — the ref bookkeeping must not
    // live inside the `setPositions` updater, because React may invoke an updater
    // twice (StrictMode), and the second pass would see its own writes and
    // conclude nothing had changed.
    const adopt: [string, Pos][] = [];
    const live = new Set<string>();
    for (const c of cards) {
      live.add(c.id);
      const before = seen.get(c.id);
      const moved = !before || before.x !== c.x || before.y !== c.y;
      // Never yank a card out from under the pointer mid-drag.
      const dragging = d && d.kind === "card" && d.id === c.id;
      if (moved && !dragging) adopt.push([c.id, { x: c.x, y: c.y }]);
      seen.set(c.id, { x: c.x, y: c.y });
    }
    // Drop cards that are gone (deleted, or moved off this canvas) so neither map
    // grows for the lifetime of the session.
    for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);

    setPositions((prev) => {
      const m = new Map(prev);
      for (const [id, p] of adopt) m.set(id, p);
      for (const id of [...m.keys()]) if (!live.has(id)) m.delete(id);
      return m;
    });
  }, [cards]);

  // v0.15.3: unlike card positions above, box bounds MUST re-sync on every
  // refetch (not just seed once) — server-side auto-grow changes w/h out from
  // under the client, and a seed-once map would keep showing the stale size
  // until the box happened to be dragged. Skip only the box currently being
  // dragged, so an in-flight drag doesn't jump under the user's pointer.
  useEffect(() => {
    if (!boxes) return;
    setBoxPos((prev) => {
      const m = new Map(prev);
      for (const b of boxes) {
        const d = dragRef.current;
        if (d && d.kind === "box" && d.id === b.id) continue;
        m.set(b.id, { ...b });
      }
      return m;
    });
  }, [boxes]);

  const applyTransform = useCallback(() => {
    const v = viewRef.current;
    if (worldRef.current)
      worldRef.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
  }, []);
  useEffect(() => applyTransform(), [applyTransform]);

  // The DOM half (subtract the surface's own offset) stays here; the arithmetic
  // half is `lib/canvasView.ts`, where it's unit-testable (Commit B).
  const clientToWorld = useCallback((cx: number, cy: number): Pos => {
    const r = containerRef.current?.getBoundingClientRect();
    return clientToWorldPure(viewRef.current, cx - (r?.left ?? 0), cy - (r?.top ?? 0));
  }, []);

  const worldCenter = useCallback((): Pos => {
    const r = containerRef.current?.getBoundingClientRect();
    return clientToWorld(
      (r?.left ?? 0) + (r?.width ?? 800) / 2,
      (r?.top ?? 0) + (r?.height ?? 600) / 2,
    );
  }, [clientToWorld]);

  useImperativeHandle(
    ref,
    (): CanvasSurfaceHandle => ({
      clientToWorld,
      worldCenter,
      getView: () => ({ ...viewRef.current }),
      setView: (v) => {
        viewRef.current = { ...v };
        applyTransform();
      },
      getBoxes: () => [...boxPosRef.current.values()],
      setCardPosition: (id, x, y) => setPositions((prev) => new Map(prev).set(id, { x, y })),
      revealCard: (id) => {
        const card = cardsRef.current.find((c) => c.id === id);
        if (!card) return;
        const p = positionsRef.current.get(id) ?? { x: card.x, y: card.y };
        const r = containerRef.current?.getBoundingClientRect();
        const { zoom } = viewRef.current;
        // Solve `world * zoom + offset = viewport centre` for the card's centre.
        // Height is the fallback estimate the drag path already uses — a card's
        // real height isn't knowable without measuring, and being ~20px off
        // vertically doesn't matter for "look over here".
        viewRef.current = {
          x: (r?.width ?? 800) / 2 - (p.x + cardWidth / 2) * zoom,
          y: (r?.height ?? 600) / 2 - (p.y + 60) * zoom,
          zoom,
        };
        applyTransform();
        setFlashId(id);
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => setFlashId(null), 1600);
      },
    }),
    [clientToWorld, worldCenter, applyTransform, cardWidth],
  );

  // Native wheel listener (passive:false) for zoom-to-cursor.
  const [zMin, zMax] = zoomRange;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      viewRef.current = zoomAtCursor(
        viewRef.current,
        e.clientX - r.left,
        e.clientY - r.top,
        e.deltaY,
        [zMin, zMax],
      );
      applyTransform();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [applyTransform, zMin, zMax]);

  // Global drag move/up handling (pan + card/box drag).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.kind === "pan") {
        viewRef.current = {
          ...viewRef.current,
          x: d.vx + (e.clientX - d.sx),
          y: d.vy + (e.clientY - d.sy),
        };
        applyTransform();
        return;
      }
      const zoom = viewRef.current.zoom;
      d.lastX = d.startX + (e.clientX - d.sx) / zoom;
      d.lastY = d.startY + (e.clientY - d.sy) / zoom;
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      if (d.el) {
        d.el.style.left = d.lastX + "px";
        d.el.style.top = d.lastY + "px";
      }
    };
    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.kind === "pan") {
        setPanning(false);
        return;
      }
      if (!d.moved) return;
      const { id, lastX: x, lastY: y } = d;
      if (d.kind === "card") {
        setPositions((prev) => new Map(prev).set(id, { x, y }));
        const w = d.el?.offsetWidth ?? cardWidth;
        const h = d.el?.offsetHeight ?? 120;
        cbRef.current.onCardMoved(id, x, y, w, h);
      } else {
        const b = boxPosRef.current.get(id);
        if (b) {
          setBoxPos((prev) => new Map(prev).set(id, { ...b, x, y }));
          cbRef.current.onBoxMoved?.(id, x, y);
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [applyTransform, cardWidth]);

  const startPan = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = {
      kind: "pan",
      sx: e.clientX,
      sy: e.clientY,
      vx: viewRef.current.x,
      vy: viewRef.current.y,
    };
    setPanning(true);
  };

  const startCardDrag = (e: React.PointerEvent, c: SurfaceCard) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const start = positions.get(c.id) ?? { x: c.x, y: c.y };
    dragRef.current = {
      kind: "card",
      id: c.id,
      el: e.currentTarget as HTMLElement,
      sx: e.clientX,
      sy: e.clientY,
      startX: start.x,
      startY: start.y,
      lastX: start.x,
      lastY: start.y,
      moved: false,
    };
  };

  const startBoxDrag = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const b = boxPos.get(id);
    if (!b) return;
    dragRef.current = {
      kind: "box",
      id,
      el: e.currentTarget as HTMLElement,
      sx: e.clientX,
      sy: e.clientY,
      startX: b.x,
      startY: b.y,
      lastX: b.x,
      lastY: b.y,
      moved: false,
    };
  };

  return (
    <div
      ref={containerRef}
      className={"board" + (panning ? " panning" : "")}
      style={{ flex: 1, minWidth: 0 }}
      onPointerDown={startPan}
      onContextMenu={onSurfaceContextMenu}
    >
      {toolbar && (
        <div className="board-toolbar" onPointerDown={(e) => e.stopPropagation()}>
          {toolbar}
        </div>
      )}

      <div ref={worldRef} className="board-world">
        {/* Boxes (behind cards) */}
        {(boxes ?? []).map((raw) => {
          const b = boxPos.get(raw.id) ?? raw;
          return (
            <div
              key={b.id}
              className="board-box"
              style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
              onPointerDown={(e) => startBoxDrag(e, b.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onBoxContextMenu?.(b.id, e);
              }}
            >
              {renderBox?.(b.id)}
            </div>
          );
        })}

        {/* Cards */}
        {cards.map((c) => {
          const p = positions.get(c.id) ?? { x: c.x, y: c.y };
          return (
            <div
              key={c.id}
              className={"board-card" + (flashId === c.id ? " board-card-flash" : "")}
              style={{ left: p.x, top: p.y }}
              onPointerDown={(e) => startCardDrag(e, c)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onCardDoubleClick?.(c.id, e);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onCardContextMenu?.(c.id, e);
              }}
            >
              {renderCard(c.id)}
            </div>
          );
        })}

        {overlay}
      </div>

      {chrome}
    </div>
  );
});

export default CanvasSurface;
