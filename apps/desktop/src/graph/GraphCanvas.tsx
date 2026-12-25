import { useEffect, useRef, type RefObject } from "react";
import type { VaultGraph } from "../lib/api";
import type { GraphAction, GraphCamera, GraphGrouping } from "./contract";
import { GpuPainter, isLarge } from "./gpu";
import { GraphPainter, type GraphTheme, type Rgb } from "./paint";
import { GraphScene } from "./scene";

type Props = {
  graph: VaultGraph;
  grouping: GraphGrouping;
  /** `object:<id>`, `collection:<id>` or `inbox`. */
  selected: string | null;
  hovered: string | null;
  /** Points to light up together, without selecting any. */
  marked: readonly string[];
  onHover: (key: string | null) => void;
  onSelect: (key: string | null) => void;
  autoRotate: boolean;
  /** Holds the slow turn while search, a menu or a dialog is open. */
  paused: boolean;
  /** Read once when the canvas mounts. After that it holds the pose the view is heading for. */
  cameraRef: RefObject<GraphCamera>;
  actionRef: RefObject<((action: GraphAction) => void) | null>;
};

/** How long a sketched view has to rest before it is drawn in full. */
const REST_MS = 160;
/** Attempts at the graphics card per visit. It can be away for a moment while a laptop changes cards. */
const CARD_TRIES = 3;

/** How far a press may wander and still be a click. */
const DRAG_THRESHOLD = 4;

/** Canvas can't read `var(--token)`, and a token is an `oklch()`: let the browser turn it into RGB. */
function readTheme(host: HTMLElement): GraphTheme {
  const css = getComputedStyle(host);
  const pixel = document.createElement("canvas");
  pixel.width = pixel.height = 1;
  const ctx = pixel.getContext("2d", { willReadFrequently: true });
  const colour = (token: string): Rgb => {
    if (!ctx) return [128, 128, 128];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css.getPropertyValue(token).trim();
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  };
  return {
    ground: colour("--background"),
    ink: colour("--foreground"),
    quiet: colour("--muted-foreground"),
    accent: colour("--primary"),
    onAccent: colour("--primary-foreground"),
    dark: document.documentElement.classList.contains("dark"),
    family: css.fontFamily,
    medium: css.getPropertyValue("--font-weight-medium").trim() || "normal",
    strong: css.getPropertyValue("--font-weight-semibold").trim() || "bold",
  };
}

type Stage = { scene: GraphScene; wake: () => void };

/**
 * v0.42: the Vault drawn as a globe of curved fans that can be turned. It fills its positioned
 * parent and draws no controls. React says what to show; `GraphScene` owns motion and
 * `GraphPainter` the pixels, so nothing re-renders while the view moves.
 *
 * A large Vault has its lines and points drawn by the graphics card (`GpuPainter`, v0.42.2) on a
 * second canvas under this one. It is made here rather than in the JSX because a canvas whose
 * context was given back can never have another, and StrictMode mounts everything twice.
 */
export default function GraphCanvas(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const { graph, grouping, selected, hovered, marked, autoRotate, paused, cameraRef, actionRef } = props;

  // Declared before the effects that feed it: they run in order, so the scene exists by then.
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;

    const scene = new GraphScene(cameraRef.current);
    const painter = new GraphPainter(readTheme(canvas));
    let ratio = 0;
    let frame = 0;
    let timer = 0;
    let lastDraw = 0;
    let gpu: GpuPainter | null = null;
    let noGpu = false;
    let failures = 0;
    /** What the picture on the canvas shows, so that it is only drawn again when that changes. */
    let drawn: GraphCamera & { changed: number } = { ...scene.camera, changed: -1 };
    /** The canvas was cleared, or the theme changed, or the graphics card came or went. */
    let stale = true;
    /** Names are still coming or going. */
    let fading = false;
    /** The picture is a sketch (see `PaintOptions`), to be drawn in full once the view rests. */
    let sketched = false;
    let restAt = 0;

    /** Saves where the view is going, so leaving in mid-flight still comes back to a settled view. */
    const publish = () => Object.assign(cameraRef.current, scene.destination);
    const draw = (now: number) => {
      frame = 0;
      if (document.hidden) return;
      // The slow turn moves a point by a third of a pixel per frame. Half the frames look the same.
      if (scene.onlyDrifting && now - lastDraw < 30) {
        frame = requestAnimationFrame(draw);
        return;
      }
      lastDraw = now;
      if (ratio !== window.devicePixelRatio) measure();
      const wait = scene.step(now);
      const { yaw, pitch, zoom, panX, panY } = scene.camera;
      const turned =
        yaw !== drawn.yaw || pitch !== drawn.pitch || zoom !== drawn.zoom || panX !== drawn.panX || panY !== drawn.panY;
      const moved = stale || fading || turned || scene.changed !== drawn.changed;
      const rested = !moved && sketched && now >= restAt;
      // A pointer crossing a view that stands still wakes this for every step it takes. It neither
      // draws anything nor puts off the full picture.
      if (moved || rested) {
        const card = graphicsCard();
        sketched = !card && !rested && isLarge(scene.model);
        if (sketched) restAt = now + REST_MS;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        fading = painter.paint(ctx, scene, now, { gpu: card, sketch: sketched ? 1 / ratio : undefined });
        drawn = { yaw, pitch, zoom, panX, panY, changed: scene.changed };
        stale = false;
      }
      publish();
      if (wait === 0 || fading) frame = requestAnimationFrame(draw);
      else if (sketched) timer = window.setTimeout(wake, Math.max(0, restAt - now));
      else if (wait < Infinity) timer = window.setTimeout(wake, wait);
    };
    /** Something the scene doesn't know about has changed, so what is on the canvas won't do. */
    const redraw = () => {
      stale = true;
      wake();
    };
    const wake = () => {
      publish();
      window.clearTimeout(timer);
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const noCard = () => {
      gpu?.dispose();
      gpu = null;
      noGpu = true;
      failures++;
      return null;
    };
    /** Something is different now, so a card that wouldn't do may be worth asking again. */
    const askAgain = () => {
      if (failures < CARD_TRIES) noGpu = false;
    };
    /** The graphics card, if this Vault is worth it and the card is there and ready. */
    const graphicsCard = (): GpuPainter | null => {
      if (!isLarge(scene.model)) {
        gpu?.dispose();
        gpu = null;
        askAgain();
        return null;
      }
      if (noGpu) return null;
      if (!gpu) {
        gpu = GpuPainter.create(redraw);
        if (!gpu) return noCard();
        gpu.canvas.setAttribute("aria-hidden", "true");
        gpu.canvas.className = "pointer-events-none absolute inset-0 -z-1 size-full";
        host.append(gpu.canvas);
      }
      const usable = gpu.ready && gpu.resize(canvas.width, canvas.height, ratio);
      if (gpu.broken) return noCard();
      // Hidden rather than cleared: a lost canvas can't be cleared.
      gpu.canvas.style.visibility = usable ? "visible" : "hidden";
      return usable ? gpu : null;
    };
    const measure = () => {
      ratio = window.devicePixelRatio;
      const { clientWidth, clientHeight } = host;
      const [w, h] = [Math.round(clientWidth * ratio), Math.round(clientHeight * ratio)];
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        askAgain();
      }
      stale = true;
      scene.resize(clientWidth, clientHeight, performance.now());
    };

    const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onReduced = () => {
      scene.reduced = reducedQuery.matches;
      wake();
    };
    scene.reduced = reducedQuery.matches;
    reducedQuery.addEventListener("change", onReduced);

    const onAwake = () => {
      scene.awake = !document.hidden && document.hasFocus();
      scene.touch(performance.now());
      askAgain();
      // Drawn again even if nothing changed: a browser may drop a hidden canvas's picture.
      redraw();
    };
    // Focus moving into an iframe or the window losing it arrive as `blur` before `hasFocus` agrees.
    const onBlur = () => {
      scene.awake = false;
      wake();
    };
    window.addEventListener("focus", onAwake);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onAwake);

    const retheme = () => {
      painter.setTheme(readTheme(canvas));
      redraw();
    };
    const themeObserver = new MutationObserver(retheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    let mounted = true;
    void document.fonts.ready.then(() => {
      if (mounted) retheme();
    });

    // Moved to a screen with another scale: the size in CSS pixels, which the observer below
    // watches, can stay the same. A query only fires once, on leaving the scale it names.
    let scaleQuery: MediaQueryList | null = null;
    const watchScale = () => {
      scaleQuery?.removeEventListener("change", onScale);
      scaleQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      scaleQuery.addEventListener("change", onScale);
    };
    const onScale = () => {
      watchScale();
      measure();
      wake();
    };
    watchScale();

    const sizeObserver = new ResizeObserver(() => {
      measure();
      // Setting a canvas's size clears it, so draw again before the browser shows the blank.
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      draw(performance.now());
    });

    // --- Pointer ---

    const pointers = new Map<number, { x: number; y: number }>();
    let press: { x: number; y: number; dragging: boolean; panning: boolean } | null = null;
    let trail: { x: number; y: number; at: number }[] = [];

    const place = (e: PointerEvent | WheelEvent) => {
      const box = canvas.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const keyAt = (x: number, y: number): string | null => {
      const id = painter.hit(scene, x, y);
      return id === -1 ? null : (scene.model.nodes[id]?.key ?? null);
    };
    const hover = (key: string | null) => {
      canvas.style.cursor = press?.dragging ? "grabbing" : key === null ? "grab" : "pointer";
      if (key !== latest.current.hovered) latest.current.onHover(key);
    };

    const onDown = (e: PointerEvent) => {
      if (e.button > 1) return;
      const at = place(e);
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, at);
      // The first finger's drag becomes part of the pinch and can no longer be a click.
      if (pointers.size > 1 && press) press.dragging = true;
      else press = { ...at, dragging: false, panning: e.shiftKey || e.button === 1 };
      if (e.button === 1) e.preventDefault();
      trail = [{ ...at, at: e.timeStamp }];
      scene.holding = true;
      scene.touch(performance.now());
      wake();
    };
    const onMove = (e: PointerEvent) => {
      const at = place(e);
      const now = performance.now();
      const was = pointers.get(e.pointerId);
      scene.touch(now);
      if (!was || !press) {
        hover(keyAt(at.x, at.y));
        wake();
        return;
      }
      if (pointers.size === 2) {
        const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
        const before = Math.hypot(was.x - other.x, was.y - other.y);
        const after = Math.hypot(at.x - other.x, at.y - other.y);
        const factor = before > 10 ? after / before : 1;
        const middle = { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 };
        scene.pinch(factor, middle.x, middle.y, (at.x - was.x) / 2, (at.y - was.y) / 2, now);
      } else if (press.dragging || Math.hypot(at.x - press.x, at.y - press.y) > DRAG_THRESHOLD) {
        if (!press.dragging) {
          press.dragging = true;
          hover(null);
        }
        const dx = at.x - was.x;
        const dy = at.y - was.y;
        if (press.panning) scene.pan(dx, dy, now);
        else scene.orbit(dx, dy, now);
        trail = [...trail.filter((p) => e.timeStamp - p.at < 80), { ...at, at: e.timeStamp }];
      } else return;
      pointers.set(e.pointerId, at);
      wake();
    };
    const onUp = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId) || !press) return;
      const at = place(e);
      if (pointers.size) return;
      const { dragging, panning } = press;
      press = null;
      scene.holding = false;
      if (e.type === "pointerup" && !dragging) {
        if (e.button === 0) latest.current.onSelect(keyAt(at.x, at.y));
      } else if (dragging && !panning) {
        const first = trail.find((p) => e.timeStamp - p.at < 80);
        const ms = first ? e.timeStamp - first.at : 0;
        if (first && ms > 8) scene.fling((at.x - first.x) / ms, (at.y - first.y) / ms, performance.now());
      }
      if (e.type === "pointerup") hover(keyAt(at.x, at.y));
      wake();
    };
    const onLeave = () => {
      if (!press) hover(null);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = place(e);
      const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scene.height : 1;
      // A trackpad pinch arrives as a wheel with Ctrl held, in much smaller steps.
      const step = Math.max(-160, Math.min(160, e.deltaY * lines)) * (e.ctrlKey ? 0.009 : 0.0019);
      scene.zoomAt(Math.exp(-step), at.x, at.y, performance.now());
      wake();
    };
    const act = (action: GraphAction) => {
      scene.act(action, performance.now());
      wake();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const now = performance.now();
      const pan = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
      if (e.shiftKey && pan) scene.pan(pan[0], pan[1], now);
      else if (e.key === "ArrowLeft") act("left");
      else if (e.key === "ArrowRight") act("right");
      else if (e.key === "ArrowUp") scene.orbit(0, 24, now);
      else if (e.key === "ArrowDown") scene.orbit(0, -24, now);
      else if (e.key === "+" || e.key === "=") act("in");
      else if (e.key === "-" || e.key === "_") act("out");
      else if (e.key === "0" || e.key === "Home") act("fit");
      else return;
      e.preventDefault();
      wake();
    };

    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("keydown", onKey);
    // The 2D canvas lives on the graphics card too, and comes back empty after a driver reset.
    canvas.addEventListener("contextrestored", redraw);

    actionRef.current = act;
    stageRef.current = { scene, wake };
    scene.awake = !document.hidden && document.hasFocus();
    sizeObserver.observe(host);

    return () => {
      mounted = false;
      stageRef.current = null;
      if (actionRef.current === act) actionRef.current = null;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      sizeObserver.disconnect();
      themeObserver.disconnect();
      reducedQuery.removeEventListener("change", onReduced);
      scaleQuery?.removeEventListener("change", onScale);
      window.removeEventListener("focus", onAwake);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onAwake);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("keydown", onKey);
      canvas.removeEventListener("contextrestored", redraw);
      gpu?.dispose();
    };
  }, [cameraRef, actionRef]);

  useEffect(() => {
    const stage = stageRef.current;
    stage?.scene.setGraph(graph, grouping, performance.now());
    stage?.wake();
  }, [graph, grouping]);

  useEffect(() => {
    const stage = stageRef.current;
    stage?.scene.setSelected(selected, performance.now());
    stage?.wake();
  }, [selected]);

  useEffect(() => {
    const stage = stageRef.current;
    stage?.scene.setHovered(hovered);
    stage?.wake();
  }, [hovered]);

  useEffect(() => {
    const stage = stageRef.current;
    stage?.scene.setMarked(marked);
    stage?.wake();
  }, [marked]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const { scene, wake } = stage;
    const now = performance.now();
    if (autoRotate && !scene.autoRotate) scene.play(now);
    if (scene.paused && !paused) scene.touch(now);
    scene.autoRotate = autoRotate;
    scene.paused = paused;
    wake();
  }, [autoRotate, paused]);

  return (
    <div className="absolute inset-0 isolate">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="img"
        aria-label="Graph of the Vault. Arrow keys turn it, Shift with arrow keys moves it, plus and minus zoom, Home fits everything. The panel beside it lists the same Objects."
        className="absolute inset-0 size-full touch-none cursor-grab outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
      />
    </div>
  );
}
