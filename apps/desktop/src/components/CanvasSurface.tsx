import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  clientToWorld as clientToWorldPure,
  contentBounds,
  contentInView,
  DEFAULT_ZOOM_RANGE,
  fitView,
  TOOLBAR_INSET,
  BOX_FOCUS_MAX_ZOOM,
  sameView,
  boxNesting,
  viewBetween,
  zoomDetail,
  steppedZoom,
  wheelView,
  zoomBy,
  zoomTo,
  type Rect,
  type View,
} from "../lib/canvasView";
import { useCanvasLock } from "../lib/canvasLock";
import { reducedMotion } from "../lib/entering";
import { isMacOS } from "../lib/platform";
import CanvasZoomPill, { type ZoomInfo } from "./CanvasZoomPill";
import { useNarrow } from "../lib/useNarrow";
import { ToolbarNarrowContext } from "./ToolbarButton";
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

/** `boxed`: it is filed in a box, so far out the box's name stands for it (`zoomDetail`). */
export type SurfaceCard = { id: string; x: number; y: number; boxed?: boolean };
export type SurfaceBox = { id: string; x: number; y: number; w: number; h: number };
type Pos = { x: number; y: number };
/** v0.44: where everything is now, in world px, with the cards measured. */
export type SurfaceLayout = { boxes: SurfaceBox[]; cards: Map<string, Rect> };
/** v0.44: what stays bright while the rest steps back. */
export type SurfaceLit = {
  cards: ReadonlySet<string>;
  boxes: ReadonlySet<string>;
  picked: { kind: "card" | "box"; id: string };
};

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
   * v0.31.1: force a box's bounds, for the same reason. Box bounds re-sync from
   * `boxes` on every refetch, but undoing a move writes back the bounds the cache
   * already holds (a move doesn't refetch), so the refetch changes nothing and the
   * frame stayed at the dropped spot.
   */
  setBoxBounds(id: string, b: { x: number; y: number; w: number; h: number }): void;
  /**
   * v0.18.3: pan (at the current zoom) so a card sits in the middle of the
   * viewport, and flash it. The screen calls this when it has to point at a card
   * the user didn't just make — pasting a link that is already here being the
   * case it was added for. No-op for an id this surface isn't rendering.
   */
  revealCard(id: string): void;
  /**
   * v0.19.8: pan and zoom so every card and box is on screen at once. Called
   * automatically on arrival (see `autoFit`); exposed so a screen can offer it
   * as a deliberate action too. No-op on an empty canvas.
   */
  fitToContent(): void;
  /** v0.44: called after every change of the view, in the same frame. Returns the way to stop. */
  subscribeView(fn: (v: View) => void): () => void;
  /** v0.44: glide until these are on screen, no closer than `maxZoom`, clear of `inset` px at each side. */
  showRects(rects: Rect[], opts: { maxZoom: number; inset?: { left: number; right: number } }): void;
}

export interface CanvasSurfaceProps {
  cards: SurfaceCard[];
  boxes?: SurfaceBox[];
  // Property-with-arrow-type, NOT method shorthand (`renderCard(id): ReactNode`).
  // TS checks method-shorthand parameters **bivariantly** even under `strict`, so a
  // handler taking a narrower argument than the surface passes would type-check and
  // fail at runtime. Arrow-property syntax gets `strictFunctionTypes`' contravariant
  // check instead. These are callbacks, never methods — nothing here is ever called
  // with a meaningful `this`.
  renderCard: (id: string) => React.ReactNode;
  renderBox?: (id: string) => React.ReactNode;

  onCardMoved: (id: string, x: number, y: number, w: number, h: number) => void;
  onBoxMoved?: (id: string, x: number, y: number) => void;
  onCardDoubleClick?: (id: string, e: React.MouseEvent) => void;
  onCardContextMenu?: (id: string, e: React.MouseEvent) => void;
  onBoxContextMenu?: (id: string, e: React.MouseEvent) => void;
  onSurfaceContextMenu?: (e: React.MouseEvent) => void;

  /** v0.44: a click (never the end of a drag) on a card or a box, or `null` on the empty canvas. */
  onPick?: (picked: { kind: "card" | "box"; id: string } | null) => void;
  /** v0.44: a card or box is being dragged (`true`), or was let go. */
  onGrab?: (grabbed: boolean) => void;
  /** v0.44: after cards or boxes changed place. */
  onLayout?: (layout: SurfaceLayout) => void;
  lit?: SurfaceLit | null;
  /** v0.44: px at each side that a double-clicked box keeps clear of. */
  focusInset?: { left: number; right: number };
  /** v0.44: extra CSS variables on a box (the Inbox: how large its name may be). */
  boxStyle?: (id: string) => React.CSSProperties;
  /** v0.44: slot — the end of the zoom pill */
  pillEnd?: React.ReactNode;
  /** v0.49: the width, in px, below which the status pills drop their words. */
  pillWordsMin?: number;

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
  /**
   * v0.19.8: fit the view to the content on arrival (and on a resize the user
   * hasn't panned/zoomed since). Default true — an untouched canvas showing the
   * world origin instead of its own cards is never what was wanted.
   */
  autoFit?: boolean;
  /**
   * v0.30.7: the readable floor for that fit (`canvasOpenMode: "readable"`). The
   * arrival fit and the resize re-fit never zoom out past it, and stay centred on the
   * content, so a spread-out canvas opens legible with its edges off screen.
   * `undefined` is v0.19.8's plain fit-everything.
   */
  fitMinZoom?: number;
}

/** v0.40: canvas widths, in px, below which something steps aside. The Inbox toolbar is the
 *  longest: 699px, 725 while it says "Syncing…", 37 less without its "Add" label. The two
 *  status pills and "n to file" (v0.48) need the last one beside the zoom pill. */
const TOOLBAR_LABEL_MIN = 752;
const TOOLBAR_WORDS_MIN = 704;
const PILL_WORDS_MIN = 760;

/** How long a double-click or "Fit all" takes to move the view. */
const GLIDE_MS = 260;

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
    onPick,
    onGrab,
    onLayout,
    lit,
    focusInset,
    boxStyle,
    pillEnd,
    pillWordsMin = PILL_WORDS_MIN,
    toolbar,
    overlay,
    chrome,
    zoomRange = DEFAULT_ZOOM_RANGE,
    cardWidth = 240,
    autoFit = true,
    fitMinZoom,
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
  const cbRef = useRef({ onCardMoved, onBoxMoved, onGrab, onLayout });
  cbRef.current = { onCardMoved, onBoxMoved, onGrab, onLayout };
  /** v0.44: this press became a drag or a pan, so the click that ends it picks nothing. */
  const travelled = useRef(false);
  const veilRef = useRef<HTMLDivElement>(null);
  const viewListeners = useRef(new Set<(v: View) => void>());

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

  // v0.30.7: every view change is also announced to the zoom pill. Through a ref,
  // because the announcer needs `contentRects`, which is defined further down.
  const publishViewRef = useRef<() => void>(() => {});

  /**
   * v0.19.8: has the user moved the view themselves since we last fitted it?
   * Wheel-zoom, panning and `revealCard` all set it, and it is what stops the
   * resize re-fit below from undoing a deliberate look at one corner.
   */
  const viewAdjusted = useRef(false);
  /** Whether this mount has already fitted (auto-fit is once per arrival). */
  const didFit = useRef(false);

  /** The frame a gliding view is waiting for (`glideTo`). */
  const glideFrame = useRef<number | null>(null);
  const stopGlide = useCallback(() => {
    if (glideFrame.current !== null) cancelAnimationFrame(glideFrame.current);
    glideFrame.current = null;
  }, []);
  useEffect(() => stopGlide, [stopGlide]);

  /** Tells the styles how far out the view is (`steppedZoom`). Written to the DOM, like the transform, so nothing re-renders. */
  const hasBoxes = boxes !== undefined;
  const shownZoom = useRef(0);
  const showDetail = useCallback((zoom: number) => {
    const stepped = steppedZoom(zoom);
    if (stepped === shownZoom.current || !worldRef.current) return;
    shownZoom.current = stepped;
    worldRef.current.style.setProperty("--zoom", stepped.toFixed(4));
    worldRef.current.dataset.detail = zoomDetail(stepped);
  }, []);

  const paintView = useCallback(() => {
    const v = viewRef.current;
    if (worldRef.current)
      worldRef.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
    if (hasBoxes) showDetail(v.zoom);
    if (veilRef.current && containerRef.current) {
      const { clientWidth: w, clientHeight: h } = containerRef.current;
      veilRef.current.style.transform = `translate(${-v.x / v.zoom}px, ${-v.y / v.zoom}px) scale(${w / v.zoom}, ${h / v.zoom})`;
    }
    for (const l of viewListeners.current) l(v);
    publishViewRef.current();
  }, [hasBoxes, showDetail]);
  /** Show `viewRef` now. Whoever sets the view outranks one that is still gliding. */
  const applyTransform = useCallback(() => {
    stopGlide();
    paintView();
  }, [stopGlide, paintView]);

  /** Move the view there in a quarter of a second, or at once when the system asks for less motion. */
  const glideTo = useCallback(
    (to: View) => {
      stopGlide();
      viewAdjusted.current = true;
      didFit.current = true;
      if (reducedMotion()) {
        viewRef.current = to;
        paintView();
        return;
      }
      const from = viewRef.current;
      const began = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, now - began) / GLIDE_MS);
        viewRef.current = t === 1 ? to : viewBetween(from, to, 1 - (1 - t) ** 3);
        glideFrame.current = t === 1 ? null : requestAnimationFrame(step);
        paintView();
      };
      glideFrame.current = requestAnimationFrame(step);
    },
    [stopGlide, paintView],
  );
  useEffect(() => applyTransform(), [applyTransform]);
  const veiled = !!lit;
  useLayoutEffect(() => {
    if (veiled) paintView();
  }, [veiled, paintView]);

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

  /**
   * Every card's and box's world rect. Card sizes are *measured* rather than
   * assumed: a card's height depends on its type and content (a bookmark with a
   * thumbnail is three times a task's), and `offsetHeight` is layout px, which
   * the world's `scale()` transform does not affect. Falls back to the drag
   * path's estimates for anything not in the DOM yet.
   */
  const cardRects = useCallback((): Map<string, Rect> => {
    const measured = new Map<string, { w: number; h: number }>();
    const els = worldRef.current?.querySelectorAll<HTMLElement>(".board-card[data-card-id]");
    for (const el of els ?? []) {
      const id = el.dataset.cardId;
      if (id) measured.set(id, { w: el.offsetWidth, h: el.offsetHeight });
    }
    return new Map(
      cardsRef.current.map((c) => {
        const p = positionsRef.current.get(c.id) ?? { x: c.x, y: c.y };
        const m = measured.get(c.id);
        return [c.id, { x: p.x, y: p.y, w: m?.w || cardWidth, h: m?.h || 120 }];
      }),
    );
  }, [cardWidth]);
  const contentRects = useCallback((): Rect[] => {
    const rects = [...cardRects().values()];
    for (const b of boxPosRef.current.values()) rects.push({ x: b.x, y: b.y, w: b.w, h: b.h });
    return rects;
  }, [cardRects]);

  // v0.44: after the commit, so the cards are measured where they now are.
  const wantsLayout = onLayout !== undefined;
  useEffect(() => {
    if (!wantsLayout) return;
    const live = new Set((boxes ?? []).map((b) => b.id));
    cbRef.current.onLayout?.({ boxes: [...boxPos.values()].filter((b) => live.has(b.id)), cards: cardRects() });
  }, [wantsLayout, positions, boxPos, boxes, cardRects]);

  const viewportSize = useCallback(() => {
    const r = containerRef.current?.getBoundingClientRect();
    return { w: r?.width ?? 800, h: r?.height ?? 600 };
  }, []);

  const fitToContent = useCallback(() => {
    const next = fitView(contentRects(), viewportSize(), {
      range: zoomRange,
      minZoom: fitMinZoom,
      topInset: TOOLBAR_INSET,
    });
    if (!next) return;
    viewRef.current = next;
    applyTransform();
    viewAdjusted.current = false;
    didFit.current = true;
  }, [contentRects, viewportSize, applyTransform, zoomRange, fitMinZoom]);

  /**
   * v0.30.7: the zoom pill's view of the view. A tiny external store rather than
   * state, because the view changes on every pan frame and state would re-render
   * every card to move one number. Coalesced to one computation per animation frame
   * — `contentRects` measures the cards, which is cheap but not free.
   */
  const zoomInfo = useRef<ZoomInfo>({ zoom: 1, allInView: true });
  const zoomListeners = useRef(new Set<() => void>());
  const zoomFrame = useRef<number | null>(null);
  const publishView = useCallback(() => {
    if (zoomFrame.current !== null) return;
    zoomFrame.current = requestAnimationFrame(() => {
      zoomFrame.current = null;
      const v = viewRef.current;
      // Before the arrival fit has run, the view is the world origin at 1:1 for
      // ~120 ms; announcing "off screen" then would flash the pill on every open.
      const settling = autoFit && !didFit.current && !viewAdjusted.current;
      const next: ZoomInfo = {
        zoom: v.zoom,
        allInView: settling || contentInView(contentBounds(contentRects()), v, viewportSize()),
      };
      const prev = zoomInfo.current;
      if (prev.zoom === next.zoom && prev.allInView === next.allInView) return;
      zoomInfo.current = next;
      for (const l of zoomListeners.current) l();
    });
  }, [contentRects, viewportSize, autoFit]);
  publishViewRef.current = publishView;
  useEffect(
    () => () => {
      if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
      // Cleared, not just cancelled: StrictMode runs this cleanup on a live mount,
      // and a handle left behind makes every later `publishView` think a frame is
      // already queued — the pill then never appears (seen in the mock).
      zoomFrame.current = null;
    },
    [],
  );
  const subscribeZoom = useCallback((l: () => void) => {
    zoomListeners.current.add(l);
    return () => {
      zoomListeners.current.delete(l);
    };
  }, []);
  const getZoomInfo = useCallback(() => zoomInfo.current, []);
  // Content moving (a drag, a Sync, a new card) can put it on or off screen without
  // the view changing, and so can the window resizing.
  useEffect(() => publishView(), [positions, boxPos, publishView]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => publishView());
    ro.observe(el);
    return () => ro.disconnect();
  }, [publishView]);

  /** v0.30.7, the pill's "Fit all": everything on screen, ignoring the readable
   *  floor. A deliberate choice, so it counts as the user's view: a resize keeps it. */
  const fitAll = useCallback(() => {
    const next = fitView(contentRects(), viewportSize(), { range: zoomRange, topInset: TOOLBAR_INSET });
    if (next) glideTo(next);
  }, [contentRects, viewportSize, glideTo, zoomRange]);

  /** The view that shows these between what covers the two sides. */
  const fitBeside = useCallback(
    (rects: Rect[], maxZoom: number, inset = { left: 0, right: 0 }): View | null => {
      const { w, h } = viewportSize();
      const room = Math.max(w / 3, w - inset.left - inset.right);
      const v = fitView(rects, { w: room, h }, { range: zoomRange, maxZoom, topInset: TOOLBAR_INSET });
      return v && { ...v, x: v.x + (room === w - inset.left - inset.right ? inset.left : 0) };
    },
    [viewportSize, zoomRange],
  );

  /** A double-click on a box: that box fills the window. Again on the same one: back to everything. */
  const focusBox = (id: string) => {
    const b = boxPos.get(id);
    if (!b) return;
    const next = fitBeside([b], BOX_FOCUS_MAX_ZOOM, focusInset);
    if (!next) return;
    if (sameView(viewRef.current, next)) fitAll();
    else glideTo(next);
  };

  /** v0.30.7, the pill's "100%": about the viewport's centre, like a wheel notch. */
  const actualSize = useCallback(() => {
    const { w, h } = viewportSize();
    const [lo, hi] = zoomRange;
    viewRef.current = zoomTo(viewRef.current, w / 2, h / 2, Math.min(hi, Math.max(lo, 1)));
    applyTransform();
    viewAdjusted.current = true;
  }, [viewportSize, applyTransform, zoomRange]);

  /**
   * v0.30.7: changing the setting while a canvas is open re-frames it — but only a
   * view that is still the automatic one; a canvas the user has moved is left alone.
   */
  const lastFloor = useRef(fitMinZoom);
  useEffect(() => {
    if (lastFloor.current === fitMinZoom) return;
    lastFloor.current = fitMinZoom;
    if (autoFit && didFit.current && !viewAdjusted.current) fitToContent();
  }, [fitMinZoom, autoFit, fitToContent]);

  /**
   * Fit on arrival, once the content is actually there. The queries resolve after
   * mount, so "on mount" is not a moment at which anything is known — this fires
   * on the first render that has any card or box.
   *
   * The delay is the load being staggered, not a paint wait: cards and boxes come
   * from two independent queries, so fitting to whichever lands first would frame
   * half the canvas. The cleanup cancels a pending fit, so every arrival of more
   * content inside the window restarts it and only the settled content is fitted.
   * A canvas the user has already panned is left alone.
   */
  useEffect(() => {
    if (!autoFit || didFit.current || viewAdjusted.current) return;
    if (cards.length === 0 && (boxes?.length ?? 0) === 0) return;
    const t = setTimeout(() => fitToContent(), 120);
    return () => clearTimeout(t);
  }, [autoFit, cards, boxes, fitToContent]);

  /**
   * Re-fit when the viewport itself changes size — the window being resized, the
   * Inspector opening, or the laptop being plugged into a second display, which
   * is where "everything is off screen now" is most jarring. Only while the view
   * is still the fitted one: once the user has panned or zoomed, a resize must
   * not throw their position away.
   */
  useEffect(() => {
    const el = containerRef.current;
    if (!autoFit || !el || typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      // The observer fires once on observe() with the current size; that is not
      // a resize and re-fitting on it would race the arrival fit above.
      if (first) {
        first = false;
        return;
      }
      if (!didFit.current || viewAdjusted.current) return;
      fitToContent();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [autoFit, fitToContent]);

  useImperativeHandle(
    ref,
    (): CanvasSurfaceHandle => ({
      clientToWorld,
      worldCenter,
      getView: () => ({ ...viewRef.current }),
      setView: (v) => {
        viewRef.current = { ...v };
        applyTransform();
        viewAdjusted.current = true;
      },
      getBoxes: () => [...boxPosRef.current.values()],
      setCardPosition: (id, x, y) => setPositions((prev) => new Map(prev).set(id, { x, y })),
      setBoxBounds: (id, b) =>
        setBoxPos((prev) => {
          const cur = prev.get(id);
          return cur ? new Map(prev).set(id, { ...cur, ...b }) : prev;
        }),
      fitToContent,
      subscribeView: (fn) => {
        viewListeners.current.add(fn);
        fn(viewRef.current);
        return () => {
          viewListeners.current.delete(fn);
        };
      },
      showRects: (rects, { maxZoom, inset }) => {
        const next = fitBeside(rects, maxZoom, inset);
        if (next) glideTo(next);
      },
      revealCard: (id) => {
        const card = cardsRef.current.find((c) => c.id === id);
        if (!card) return;
        // A deliberate look at one card outranks the fitted view — don't let a
        // later resize re-fit it away.
        viewAdjusted.current = true;
        const p = positionsRef.current.get(id) ?? { x: card.x, y: card.y };
        const r = containerRef.current?.getBoundingClientRect();
        // Too far out, a card in a box isn't drawn (`zoomDetail`): come close enough to see it.
        const drawn = !card.boxed || ["titles", "full"].includes(zoomDetail(viewRef.current.zoom));
        const zoom = drawn ? viewRef.current.zoom : 0.75;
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
    [clientToWorld, worldCenter, applyTransform, cardWidth, fitToContent, fitBeside, glideTo],
  );

  // Native wheel listener (passive:false): zoom on Windows, move or zoom on a Mac (`wheelView`).
  const [zMin, zMax] = zoomRange;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // The scale the current Mac pinch last reported, or null when no pinch is under way.
    let pinch: number | null = null;
    const show = (next: (cx: number, cy: number) => View, e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      viewRef.current = next(e.clientX - r.left, e.clientY - r.top);
      applyTransform();
      viewAdjusted.current = true;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (pinch !== null && e.ctrlKey) return;
      show((cx, cy) => wheelView(viewRef.current, e, cx, cy, [zMin, zMax], isMacOS), e);
    };
    // WebKit reports a trackpad pinch as its own gesture events, which TypeScript has no types for.
    type Pinch = Event & { scale: number; clientX: number; clientY: number };
    const onPinchStart = (e: Event) => {
      e.preventDefault();
      pinch = (e as Pinch).scale || 1;
    };
    const onPinch = (e: Event) => {
      e.preventDefault();
      const g = e as Pinch;
      const factor = g.scale / (pinch ?? 1);
      pinch = g.scale;
      show((cx, cy) => zoomBy(viewRef.current, cx, cy, factor, [zMin, zMax]), g);
    };
    const onPinchEnd = (e: Event) => {
      e.preventDefault();
      pinch = null;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    if (isMacOS) {
      el.addEventListener("gesturestart", onPinchStart, { passive: false });
      el.addEventListener("gesturechange", onPinch, { passive: false });
      el.addEventListener("gestureend", onPinchEnd, { passive: false });
    }
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onPinchStart);
      el.removeEventListener("gesturechange", onPinch);
      el.removeEventListener("gestureend", onPinchEnd);
    };
  }, [applyTransform, zMin, zMax]);

  // Global drag move/up handling (pan + card/box drag).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const far = Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3;
      if (far) travelled.current = true;
      if (d.kind === "pan") {
        viewRef.current = {
          ...viewRef.current,
          x: d.vx + (e.clientX - d.sx),
          y: d.vy + (e.clientY - d.sy),
        };
        applyTransform();
        // A pan is the user placing the view themselves; a resize must not
        // silently re-fit it away afterwards.
        viewAdjusted.current = true;
        return;
      }
      const zoom = viewRef.current.zoom;
      d.lastX = d.startX + (e.clientX - d.sx) / zoom;
      d.lastY = d.startY + (e.clientY - d.sy) / zoom;
      if (far && !d.moved) {
        d.moved = true;
        cbRef.current.onGrab?.(true);
      }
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
      cbRef.current.onGrab?.(false);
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

  const locked = useCanvasLock();
  const nesting = useMemo(() => boxNesting([...boxPos.values()]), [boxPos]);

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
    if (locked) return; // reaches the surface, which pans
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
    if (locked) return;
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

  const toolbarSnug = useNarrow(containerRef, TOOLBAR_LABEL_MIN);
  const toolbarNarrow = useNarrow(containerRef, TOOLBAR_WORDS_MIN);
  const pillsNarrow = useNarrow(containerRef, pillWordsMin);

  return (
    <div
      ref={containerRef}
      className={"board" + (panning ? " panning" : "") + (locked ? " board-locked" : "") + (toolbarSnug ? " board-snug" : "") + (toolbarNarrow ? " board-narrow" : "") + (pillsNarrow ? " board-pills-narrow" : "")}
      style={{ flex: 1, minWidth: 0 }}
      onPointerDownCapture={() => {
        stopGlide();
        travelled.current = false;
      }}
      onClick={(e) => {
        if (!travelled.current && (e.target === e.currentTarget || e.target === worldRef.current)) onPick?.(null);
      }}
      onPointerDown={startPan}
      onDoubleClick={(e) => {
        // The empty canvas only, not the toolbar or a window over it.
        if (e.target === e.currentTarget || e.target === worldRef.current) fitAll();
      }}
      onContextMenu={onSurfaceContextMenu}
    >
      {toolbar && (
        <div className="board-toolbar" onPointerDown={(e) => e.stopPropagation()}>
          <ToolbarNarrowContext.Provider value={toolbarNarrow}>{toolbar}</ToolbarNarrowContext.Provider>
        </div>
      )}

      <div ref={worldRef} className="board-world">
        {/* Boxes (behind cards) */}
        {(boxes ?? []).map((raw) => {
          const b = boxPos.get(raw.id) ?? raw;
          return (
            <div
              key={b.id}
              className={
                "board-box" + (nesting.get(b.id)?.inside ? " inside" : "") + (nesting.get(b.id)?.holds ? " holds" : "") +
                (lit?.boxes.has(b.id) ? " lit" : "") +
                (lit?.picked.id === b.id ? " picked" : "")
              }
              style={{ left: b.x, top: b.y, width: b.w, height: b.h, "--w": `${b.w}px`, "--h": `${b.h}px`, ...boxStyle?.(b.id) } as React.CSSProperties}
              onPointerDown={(e) => startBoxDrag(e, b.id)}
              onClick={() => !travelled.current && onPick?.({ kind: "box", id: b.id })}
              onDoubleClick={(e) => {
                e.stopPropagation();
                focusBox(b.id);
              }}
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

        {/* v0.44: one sheet between what steps back and what stays bright, instead of a fade on
            every card. Sized with the view (`paintView`). */}
        {lit && <div ref={veilRef} className="board-veil" />}

        {/* Cards */}
        {cards.map((c) => {
          const p = positions.get(c.id) ?? { x: c.x, y: c.y };
          return (
            <div
              key={c.id}
              className={"board-card" + (c.boxed ? " boxed" : "") + (flashId === c.id ? " board-card-flash" : "") + (lit?.cards.has(c.id) ? " lit" : "") + (lit?.picked.id === c.id ? " picked" : "")}
              // v0.19.8: how `contentRects` maps a measured element back to its
              // card. Nothing else reads it.
              data-card-id={c.id}
              style={{ left: p.x, top: p.y }}
              onPointerDown={(e) => startCardDrag(e, c)}
              onClick={() => !travelled.current && onPick?.({ kind: "card", id: c.id })}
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

      <CanvasZoomPill
        empty={cards.length === 0 && (boxes?.length ?? 0) === 0}
        subscribe={subscribeZoom}
        getInfo={getZoomInfo}
        onFitAll={fitAll}
        onActualSize={actualSize}
        end={pillEnd}
      />

      {chrome}
    </div>
  );
});

export default CanvasSurface;
