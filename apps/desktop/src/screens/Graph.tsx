import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, ChevronRight, Orbit, PanelRight, Plus, X } from "lucide-react";
import { toast } from "sonner";
import GraphCanvas from "../graph/GraphCanvas";
import { initialCamera, type GraphAction, type GraphCamera, type GraphGrouping } from "../graph/contract";
import { openAttachment, type VaultGraph } from "../lib/api";
import { openFailed } from "../lib/useOpenOutside";
import {
  indexGraph,
  objectIdOf,
  objectKey,
  survivingParent,
  type GraphEntry,
  type GraphIndex,
} from "../lib/graphIndex";
import { registerGraphActions } from "../lib/graph-actions";
import { ShowInGraphContext } from "../lib/showInGraph";
import { useAttachments, useObject, useVaultGraph } from "../lib/queries";
import { cn } from "../lib/utils";
import GraphControls from "../components/graph/GraphControls";
import GraphDetails, { DETAILS_HEADING, LINK_BUTTON, type Shown } from "../components/graph/GraphDetails";
import LinkCard from "../components/graph/LinkCard";
import ImageLightbox, { type ImagePreview } from "../components/ImageLightbox";
import { DeviceSyncPill } from "../components/DeviceSyncPill";
import { AnimatedInspector } from "../components/Inspector";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import "../board.css"; // the phone sync pill's look

/** One place in the focus history: what was selected, from where, and how far down the panel. */
type Pose = {
  selected: string | null;
  /** The arrangement `camera` was looking at. In another one the same camera shows something else. */
  grouping: GraphGrouping;
  camera: GraphCamera;
  /** The view had been moved by hand, so selecting the point again would not bring it back. */
  steered: boolean;
  scroll: number;
  shown: Shown;
  /** Several Objects that arrived together and are lit up as a group. */
  marked: string[];
};

/** What Back brings back. `App.tsx` keeps it on this screen's stack entry. */
export type GraphView = Pose & { history: Pose[]; arriving: string[] | null };

const GROUPINGS: { value: GraphGrouping; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "collections", label: "Collections" },
  { value: "relationships", label: "Relationships" },
];

const HISTORY_MAX = 50;
/** How long something just made may take to show up in the snapshot. */
const ARRIVAL_MS = 8000;
/** Below this the panel would leave the drawing too little room, so it moves behind a button. */
const NARROW_PX = 760;
const ROTATE_KEY = "tesseract-graph-auto-rotate";

function useAutoRotate(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(ROTATE_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const save = useCallback((next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(ROTATE_KEY, next ? "on" : "off");
    } catch {
      // A convenience only: without storage the choice lasts until the screen closes.
    }
  }, []);
  return [on, save];
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** What the Inbox's top bar offers, for the Graph as the main view (v0.42.1). */
export interface GraphHome {
  /** Opens the create bar. */
  onAdd: () => void;
  /** The key combination that opens it too. */
  addCombo: string;
  onSync: () => void;
  syncing: boolean;
  /** Where the phone sync pill's "Open phone sync settings" goes. */
  onOpenPhoneSettings: () => void;
}

interface GraphProps {
  /** Set while the Graph is the main view: it then stands in for the Inbox's top bar. */
  home?: GraphHome;
  /** Search or the create bar is open over the screen. */
  covered: boolean;
  /** Points to arrive at, as graph keys: something added while another screen was open. */
  fresh?: string[];
  /** Selected on arrival: "Show in Graph" in the Inspector. */
  focusId?: string;
  /** The view to restore, after Back. */
  initialView?: GraphView;
  /** Set when this Graph was opened from another screen ("Show in Graph"). */
  onBack?: () => void;
  /** Told the final view as this screen closes, however it is left. */
  onLeave: (view: GraphView) => void;
  onOpenNote: (id: string) => void;
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  onOpenMemo: (id: string) => void;
  onOpenInbox: () => void;
  onOpenCollection: (id: string) => void;
  onOpenInsights: (id: string) => void;
}

/** v0.42: the whole Vault as one picture. This part only loads it; `LoadedGraph` is the screen. */
export default function Graph(props: GraphProps) {
  const graphQ = useVaultGraph();
  // A failed refresh keeps the last good picture and says so on it.
  if (graphQ.data) {
    return (
      <LoadedGraph
        {...props}
        graph={graphQ.data}
        refreshing={graphQ.isFetching}
        failed={graphQ.isError}
        onRetry={() => void graphQ.refetch()}
      />
    );
  }
  return (
    <div className="flex h-screen flex-col">
      <Header onBack={props.onBack}>
        <span className="flex-1" />
        {props.home && <HomeButtons home={props.home} />}
      </Header>
      <div className="grid flex-1 place-items-center pb-24 text-center">
        {graphQ.isError ? (
          <div role="alert" className="max-w-sm">
            <p className="m-0 text-base font-medium">Couldn’t read the Vault</p>
            <p className="mt-1 mb-3 text-sm text-muted-foreground wrap-anywhere">{String(graphQ.error)}</p>
            <Button variant="outline" size="sm" onClick={() => void graphQ.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="m-0 text-base text-muted-foreground">
            Reading the Vault…
          </p>
        )}
      </div>
    </div>
  );
}

function LoadedGraph({
  graph,
  refreshing,
  failed,
  onRetry,
  home,
  covered,
  fresh,
  focusId,
  initialView,
  onBack,
  onLeave,
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
  onOpenInbox,
  onOpenCollection,
  onOpenInsights,
}: GraphProps & { graph: VaultGraph; refreshing: boolean; failed: boolean; onRetry: () => void }) {
  const index = useMemo(() => indexGraph(graph), [graph]);

  const [grouping, setGrouping] = useState<GraphGrouping>(initialView?.grouping ?? "overview");
  const [wanted, setWanted] = useState<string | null>(
    initialView ? initialView.selected : focusId ? objectKey(focusId) : null,
  );
  const [history, setHistory] = useState<Pose[]>(initialView?.history ?? []);
  const [shown, setShown] = useState<Shown>(initialView?.shown ?? {});
  const [marked, setMarked] = useState<string[]>(initialView?.marked ?? []);
  /** Just made, and not in the snapshot yet. */
  const [arriving, setArriving] = useState<string[] | null>(
    (initialView ? initialView.arriving : fresh) ?? null,
  );
  // A selection only counts while its point exists. It can be missing for a moment (an Object
  // made just now, in a snapshot from before it) or for good; the effect below decides which.
  const selected = wanted && index.entries.has(wanted) ? wanted : null;
  const entry = selected ? index.entries.get(selected) : undefined;
  const object = index.objects.get(objectIdOf(selected) ?? "");

  const cameraRef = useRef<GraphCamera>({ ...(initialView?.camera ?? initialCamera) });
  const actionRef = useRef<((action: GraphAction) => void) | null>(null);
  // The canvas reads its camera when it mounts. It also flies back by itself, to the overview it
  // left or to a point it is asked to focus again. Stepping back uses that flight whenever it ends
  // at the saved pose, and a fresh canvas (a cut, but exact) when it would not.
  const [canvasRun, setCanvasRun] = useState(0);
  const steered = useRef(initialView?.steered ?? false);
  /** The canvas and arrangement the overview was left from: only that canvas can fly back to it,
   *  and only in that arrangement is it still the overview the person had. */
  const overviewLeft = useRef<{ run: number; grouping: GraphGrouping } | null>(null);

  const [hovered, setHovered] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useAutoRotate();
  const reducedMotion = useReducedMotion();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [link, setLink] = useState<{ sourceId: string; targetId: string | null } | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [inspectorId, setInspectorId] = useState<string | null>(null);

  // --- Layout: the panel beside the drawing, or over it in a narrow window -------------------
  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelButtonRef = useRef<HTMLButtonElement>(null);
  const panelCloseRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setNarrow(root.clientWidth < NARROW_PX);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(root);
    return () => watcher.disconnect();
  }, []);
  const panelShown = !narrow || panelOpen;
  const openPanel = () => {
    setPanelOpen(true);
    requestAnimationFrame(() => panelCloseRef.current?.focus());
  };
  const closePanel = useCallback(() => {
    setPanelOpen(false);
    setLink(null);
    requestAnimationFrame(() => panelButtonRef.current?.focus());
  }, []);

  // --- Selection and history -----------------------------------------------------------------
  const scrollRef = useRef<HTMLDivElement>(null);
  const wantedScroll = useRef(initialView?.scroll ?? 0);
  // Read as it scrolls, not on the way out: by then the panel is already gone.
  const scrollTop = useRef(wantedScroll.current);
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = wantedScroll.current;
    scrollTop.current = wantedScroll.current;
  }, [selected, grouping, marked]);

  const pose = (): Pose => ({
    selected,
    grouping,
    camera: { ...cameraRef.current },
    steered: steered.current,
    scroll: scrollTop.current,
    shown,
    marked,
  });
  const refocus = useRef(false);
  const goTo = useCallback((key: string | null, scroll = 0, lists: Shown = {}, group: string[] = []) => {
    refocus.current = !!scrollRef.current?.contains(document.activeElement);
    wantedScroll.current = scroll;
    setWanted(key);
    setShown(lists);
    setMarked(group);
    setLink(null);
    setHovered(null);
    steered.current = false;
  }, []);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    document.getElementById(DETAILS_HEADING)?.focus({ preventScroll: true });
  }, [selected]);

  const latest = useRef({ pose, selected, marked, link, history, canvasRun, grouping });
  latest.current = { pose, selected, marked, link, history, canvasRun, grouping };
  const canFlyToOverview = useCallback(() => {
    const [left, now] = [overviewLeft.current, latest.current];
    return left?.run === now.canvasRun && left.grouping === now.grouping;
  }, []);

  /** Back to nothing selected. A canvas that never showed the overview has no pose to return to. */
  const clear = useCallback(() => {
    setHistory([]);
    if (!canFlyToOverview()) actionRef.current?.("fit");
    goTo(null);
  }, [goTo, canFlyToOverview]);

  const select = useCallback(
    (key: string | null) => {
      const now = latest.current;
      if (now.link) {
        // Picking a target: the source stays selected, and a click on empty space means nothing.
        if (!key) return;
        const id = objectIdOf(key);
        if (!id) toast("Only Objects can be linked");
        else if (id === now.link.sourceId) toast("An Object can’t be linked to itself");
        else setLink({ ...now.link, targetId: id });
        return;
      }
      if (!key && now.marked.length) {
        // The view and the list stay where they are; only the lights go out.
        wantedScroll.current = scrollTop.current;
        return setMarked([]);
      }
      if (key === now.selected) return;
      if (!key) return clear();
      setHistory([...now.history, now.pose()].slice(-HISTORY_MAX));
      if (!now.selected) overviewLeft.current = { run: now.canvasRun, grouping: now.grouping };
      goTo(key);
    },
    [goTo, clear],
  );

  const stepBack = useCallback(() => {
    const now = latest.current;
    const last = now.history.at(-1);
    if (!last) {
      if (now.selected) clear();
      return;
    }
    setHistory(now.history.slice(0, -1));
    if (last.grouping !== now.grouping) {
      // The person has since rearranged the graph, and Escape is not asking to undo that. The old
      // camera belongs to the old arrangement, so the point is framed afresh where it is now.
      if (!last.selected) actionRef.current?.("fit");
      goTo(last.selected, last.selected ? last.scroll : 0, last.selected ? last.shown : {}, last.marked);
      return;
    }
    goTo(last.selected, last.scroll, last.shown, last.marked);
    // From one overview to another no selection changes, so the canvas has nothing to fly back from.
    const flies = last.selected ? !last.steered : now.selected !== null && canFlyToOverview();
    if (!flies) {
      cameraRef.current = { ...last.camera };
      setCanvasRun((n) => n + 1);
    }
    steered.current = last.steered;
  }, [goTo, clear, canFlyToOverview]);

  const fitAll = useCallback(() => {
    setHistory([]);
    goTo(null);
    actionRef.current?.("fit");
  }, [goTo]);
  const act = (action: GraphAction) => {
    if (action === "fit") return fitAll();
    steered.current = true;
    actionRef.current?.(action);
  };
  const pressedAt = useRef<{ x: number; y: number } | null>(null);

  // --- Arriving: a search result, or what the create bar or a paste has just made (v0.42.1) -------------------------
  useEffect(
    () => registerGraphActions({ arrive: (keys) => setArriving((waiting) => [...(waiting ?? []), ...keys]) }),
    [],
  );
  useEffect(() => {
    // The snapshot that holds them is on its way; until then the view stays as it is.
    if (!arriving?.every((key) => index.entries.has(key))) return;
    setArriving(null);
    const now = latest.current;
    if (arriving.length === 1 && arriving[0] === now.selected) {
      // Searched for what is already selected. If the view was moved off it, frame it again.
      if (now.link) setLink(null);
      if (steered.current) {
        cameraRef.current = { ...initialCamera };
        setCanvasRun((n) => n + 1);
        steered.current = false;
      }
      return;
    }
    // Escape leads back to exactly where the person was.
    setHistory([...now.history, now.pose()].slice(-HISTORY_MAX));
    if (arriving.length === 1) {
      if (!now.selected) overviewLeft.current = { run: now.canvasRun, grouping: now.grouping };
      goTo(arriving[0]);
      return;
    }
    // Several have no one point to open out, so the whole Vault is shown with all of them lit.
    goTo(null, 0, {}, arriving);
    actionRef.current?.("fit");
  }, [arriving, index, goTo]);
  // One of them may never come: undone or trashed at once. The others must not wait for it.
  const inGraph = useRef(index);
  inGraph.current = index;
  useEffect(() => {
    if (!arriving) return;
    const timer = window.setTimeout(() => {
      const here = arriving.filter((key) => inGraph.current.entries.has(key));
      setArriving(here.length ? here : null);
    }, ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  }, [arriving]);

  // The point that was selected has gone: trashed here, or on the phone.
  const before = useRef<GraphIndex>(index);
  useEffect(() => {
    if (wanted && !index.entries.has(wanted)) {
      if (refreshing) return;
      const parent = survivingParent(before.current, index, wanted);
      toast(
        before.current.entries.has(wanted)
          ? "That is no longer in the Vault"
          : "That Object isn’t in the graph. It may be in Trash.",
      );
      setHistory((h) => h.filter((p) => !p.selected || index.entries.has(p.selected)));
      goTo(parent);
    }
    if (link && !index.objects.has(link.sourceId)) setLink(null);
    else if (link?.targetId && !index.objects.has(link.targetId)) {
      toast("The Object you picked is no longer in the Vault");
      setLink({ ...link, targetId: null });
    }
    before.current = index;
  }, [index, wanted, refreshing, link, goTo]);

  // Kept on the route entry as this screen closes, whichever way it is left: Open, the rail, a
  // shortcut or the search popup. The refs are the live values, so nothing is saved per frame.
  const leaving = useRef<() => void>(() => undefined);
  leaving.current = () => onLeave({ ...pose(), selected: wanted, history, arriving });
  useLayoutEffect(() => () => leaving.current(), []);

  const changeGrouping = (next: GraphGrouping) => {
    wantedScroll.current = 0;
    if (selected) steered.current = false; // the canvas frames the selection again
    else setShown({});
    setGrouping(next);
  };

  /** Closes the link picker. Its fields held the focus, so the button that opened it takes it. */
  const closeLink = useCallback(() => {
    const inside = scrollRef.current?.contains(document.activeElement);
    setLink(null);
    if (inside) requestAnimationFrame(() => document.getElementById(LINK_BUTTON)?.focus({ preventScroll: true }));
  }, []);

  // --- Opening -------------------------------------------------------------------------------
  const detailQ = useObject(object?.id ?? null);
  const filesQ = useAttachments(object?.id ?? null);
  const openLabel = labelForOpen(entry, object?.type, {
    url: webAddress(object?.type, detailQ.data?.content ?? null),
    file: isFile(object?.type) || !!filesQ.data?.length,
    loading: detailQ.isLoading || filesQ.isLoading,
  });
  const open = (key: string) => {
    const target = index.entries.get(key);
    if (!target) return;
    if (target.kind === "inbox") return onOpenInbox();
    const id = target.id;
    if (!id) return;
    if (target.kind === "collection") return onOpenCollection(id);
    const type = index.objects.get(id)?.type;
    if (type === "custom_canvas") return onOpenCanvas(id);
    if (type === "note") return onOpenNote(id);
    if (type === "canvas_drawing") return onOpenDrawing(id);
    if (type === "voice_memo") return onOpenMemo(id);
    // Everything else opens the way it does on the Inbox. Only the selected Object gets here.
    const url = webAddress(type, detailQ.data?.content ?? null);
    const files = filesQ.data ?? [];
    const image = files.find((f) => f.mimeType?.startsWith("image/"));
    if (url) openUrl(url).catch((e) => toast.error(`Couldn’t open the link: ${String(e)}`));
    else if (type === "image" && image) setPreview({ src: convertFileSrc(image.filePath), path: image.filePath });
    else if ((files[0] || isFile(type)) && detailQ.data) {
      const file = detailQ.data;
      openAttachment(id).catch((e) => openFailed(file, e));
    }
    else setInspectorId(id);
  };

  // --- Escape: the innermost open thing first, then one step back ------------------------------
  const escape = useRef<() => void>(() => undefined);
  escape.current = () => {
    if (preview) return; // the lightbox closes itself
    if (inspectorId) setInspectorId(null);
    else if (link) closeLink();
    else if (narrow && panelOpen) closePanel();
    else stepBack();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Something drawn over the screen (search, a menu, a question) has its own Escape.
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="listbox"][data-state="open"], [role="menu"]')) return;
      const el = e.target as HTMLElement | null;
      if (el?.isContentEditable || ["INPUT", "TEXTAREA"].includes(el?.tagName ?? "")) return;
      escape.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const place = object ? index.placeOf(object.id) : null;
  const linkSource = link ? index.objects.get(link.sourceId) : undefined;
  const added = useMemo(() => marked.flatMap((key) => index.objects.get(objectIdOf(key) ?? "") ?? []), [marked, index]);
  const empty = index.objects.size === 0 && index.collections.length === 0;

  return (
    <ShowInGraphContext.Provider
      value={(id) => {
        setInspectorId(null);
        select(objectKey(id));
      }}
    >
      <div ref={rootRef} data-testid="graph-screen" className="relative flex h-screen min-w-0 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          <Header onBack={onBack}>
            {/* Where the selection is. With nothing selected there is no path to show. */}
            <div className="min-w-0 flex-1">
              {selected && (
                <nav aria-label="Graph focus" className="-ml-1 flex min-w-0 items-center gap-1 text-sm">
                  <Crumb label="Vault" onClick={fitAll} />
                  {place && (
                    <>
                      <Separator />
                      <Crumb label={place.label} onClick={() => select(place.key)} />
                    </>
                  )}
                  <Separator />
                  <span title={entry?.label} className="min-w-0 truncate px-1" aria-current="true">
                    {entry?.label}
                  </span>
                </nav>
              )}
            </div>
            <Select value={grouping} onValueChange={(v) => changeGrouping(v as GraphGrouping)}>
              <SelectTrigger size="sm" aria-label="Group by" className="min-w-[128px] shrink-0 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {GROUPINGS.map((g) => (
                  <SelectItem key={g.value} value={g.value}>
                    {g.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {home && <HomeButtons home={home} />}
            {narrow && (
              <Button
                ref={panelButtonRef}
                variant="ghost"
                size="sm"
                aria-expanded={panelOpen}
                onClick={openPanel}
                className="shrink-0"
              >
                <PanelRight /> Details
              </Button>
            )}
          </Header>

          <div
            className="relative min-h-0 flex-1 overflow-hidden"
            onPointerDownCapture={(e) => {
              pressedAt.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerMoveCapture={(e) => {
              const from = pressedAt.current;
              if (from && e.buttons && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4) steered.current = true;
            }}
            onWheelCapture={() => {
              steered.current = true;
            }}
            onKeyDownCapture={(e) => {
              if (e.key === "Home" || e.key === "0") {
                // The canvas would fit the view and leave the point selected; do what Fit all does.
                e.preventDefault();
                e.stopPropagation();
                fitAll();
              } else if (/^(Arrow|[-+=_]$)/.test(e.key)) steered.current = true;
            }}
          >
            {empty ? (
              <div className="grid size-full place-items-center px-6 text-center">
                <div className="max-w-xs">
                  <p className="m-0 text-base font-medium">Nothing to draw yet</p>
                  <p className="mt-1 mb-3 text-sm text-muted-foreground">
                    Notes, links and files you capture show up here, joined by the Relationships between them.
                  </p>
                  {home ? (
                    <Button variant="outline" size="sm" onClick={home.onAdd}>
                      <Plus /> Add something
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" onClick={onOpenInbox}>
                      Open Inbox
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <GraphCanvas
                key={canvasRun}
                graph={graph}
                grouping={grouping}
                selected={selected}
                hovered={hovered}
                marked={marked}
                onHover={setHovered}
                onSelect={select}
                autoRotate={autoRotate && !reducedMotion}
                paused={
                  covered ||
                  settingsOpen ||
                  phoneOpen ||
                  link !== null ||
                  preview !== null ||
                  inspectorId !== null ||
                  (narrow && panelOpen)
                }
                cameraRef={cameraRef}
                actionRef={actionRef}
              />
            )}
            {failed && (
              <div
                role="alert"
                className="absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-popover py-1.5 pr-1.5 pl-3 text-sm whitespace-nowrap shadow-md"
              >
                Couldn’t refresh the graph
                <Button variant="outline" size="xs" disabled={refreshing} onClick={onRetry}>
                  Try again
                </Button>
              </div>
            )}
            {link && !link.targetId && (
              <p className="pointer-events-none absolute bottom-2 left-1/2 m-0 -translate-x-1/2 rounded-lg border bg-popover px-3 py-1.5 text-sm whitespace-nowrap shadow-md">
                Click the Object to link to
              </p>
            )}
          </div>

          <GraphControls
            total={index.objects.size}
            autoRotate={autoRotate}
            reducedMotion={reducedMotion}
            settingsOpen={settingsOpen}
            onSettingsOpen={setSettingsOpen}
            onAutoRotate={setAutoRotate}
            onAction={act}
            phone={home && <DeviceSyncPill onOpenPhoneSettings={home.onOpenPhoneSettings} onOpenChange={setPhoneOpen} />}
          />
        </div>

        <aside
          aria-label="Graph details"
          className={cn(
            "flex-col border-l bg-card",
            panelShown ? "flex" : "hidden",
            narrow
              ? "absolute inset-y-0 right-0 z-10 w-[min(340px,calc(100%-48px))] shadow-lg"
              : "w-[clamp(272px,29%,400px)] shrink-0",
          )}
        >
          <div className="flex h-12 shrink-0 items-center justify-between px-5 text-sm font-medium">
            Details
            {narrow && (
              <Button
                ref={panelCloseRef}
                variant="ghost"
                size="icon-xs"
                aria-label="Close details"
                title="Close"
                onClick={closePanel}
              >
                <X />
              </Button>
            )}
          </div>
          <div
            ref={scrollRef}
            onScroll={(e) => {
              scrollTop.current = e.currentTarget.scrollTop;
            }}
            // relative: the screen-reader text in the rows is absolute, and would otherwise make
            // the whole screen taller than the window instead of scrolling with the list.
            className="relative min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-8"
          >
            <GraphDetails
              index={index}
              grouping={grouping}
              selected={selected}
              added={added}
              hovered={hovered}
              onSelect={select}
              onHover={setHovered}
              shown={shown}
              onShown={(list, n) => setShown((s) => ({ ...s, [list]: n }))}
              onOpen={open}
              openLabel={openLabel}
              onLink={() => object && setLink({ sourceId: object.id, targetId: null })}
              linkCard={
                link && linkSource ? (
                  <LinkCard
                    index={index}
                    source={linkSource}
                    targetId={link.targetId}
                    onTarget={(targetId) => setLink({ ...link, targetId })}
                    onHover={setHovered}
                    onClose={closeLink}
                  />
                ) : null
              }
            />
          </div>
        </aside>

        {/* Over the details panel, for the few Objects with nothing to open (a Task, a Contact). */}
        <div className="absolute inset-y-0 right-0 z-20 flex">
          <AnimatedInspector
            open={inspectorId !== null}
            objectId={inspectorId}
            onClose={() => setInspectorId(null)}
            onNavigate={(peer) => setInspectorId(peer.id)}
            onOpenInsights={onOpenInsights}
          />
        </div>
        {preview && <ImageLightbox preview={preview} onClose={() => setPreview(null)} />}

        {/* The selection in words. Rotation and hover are never announced. */}
        <p role="status" aria-live="polite" className="sr-only">
          {entry
            ? announce(entry, index)
            : added.length
              ? `${added.length} Objects just added`
              : `${index.objects.size} Objects in the Vault`}
        </p>
      </div>
    </ShowInGraphContext.Provider>
  );
}

/**
 * The one row above the drawing, level with the panel's "Details". The rail already says this is
 * the Graph, so the name is only spoken.
 */
function Header({ onBack, children }: { onBack?: () => void; children?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-6">
      <h1 className="sr-only">Graph</h1>
      {onBack && (
        <Button variant="ghost" size="icon-sm" className="-ml-1.5" aria-label="Back" title="Back" onClick={onBack}>
          <ArrowLeft />
        </Button>
      )}
      {children}
    </header>
  );
}

function HomeButtons({ home }: { home: GraphHome }) {
  return (
    <>
      <Button
        variant="outline"
        size="icon-sm"
        className="shrink-0"
        onClick={home.onAdd}
        aria-label="New"
        title={`New (${home.addCombo})`}
      >
        <Plus />
      </Button>
      <Button variant="outline" size="sm" className="shrink-0" onClick={home.onSync} disabled={home.syncing}>
        <Orbit className={home.syncing ? "animate-spin" : undefined} />
        {home.syncing ? "Syncing…" : "Sync"}
      </Button>
    </>
  );
}

function Crumb({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className="max-w-[min(160px,35%)] shrink-0 cursor-pointer truncate rounded-sm px-1 text-muted-foreground transition-colors hover:text-foreground"
    >
      {label}
    </button>
  );
}

const Separator = () => <ChevronRight size={12} className="shrink-0 text-muted-foreground/60" aria-hidden />;

function announce(entry: GraphEntry, index: GraphIndex): string {
  const parts = [`${entry.label}, ${entry.typeLabel}`];
  const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;
  if (entry.kind !== "object") parts.push(plural(index.members(entry.key).length, "Object"));
  if (entry.id && entry.kind !== "collection") {
    parts.push(plural(index.outgoing(entry.id).length, "Relationship"));
    parts.push(plural(index.incoming(entry.id).length, "Backlink"));
  }
  return parts.join(", ");
}

/** The page behind a Bookmark or Website, if its text really is an address. */
function webAddress(type: string | undefined, content: string | null): string | null {
  return (type === "bookmark" || type === "website") && content && /^https?:\/\//i.test(content) ? content : null;
}

/** Opened even when no file is listed: the phone sends the Object before it, and Rust then says so. */
const isFile = (type: string | undefined) => type === "pdf" || type === "video";

/** The Object Types with a screen of their own. */
const SCREENS = new Set(["custom_canvas", "note", "canvas_drawing", "voice_memo"]);

/** What the Open button does, named for where it goes. Null while that is still loading. */
function labelForOpen(
  entry: GraphEntry | undefined,
  type: string | undefined,
  has: { url: string | null; file: boolean; loading: boolean },
): string | null {
  if (!entry) return null;
  if (entry.kind === "inbox") return "Open Inbox";
  if (entry.kind === "collection") return "Open in Folders";
  if (type && SCREENS.has(type)) return "Open";
  if (has.loading) return null;
  if (has.url) return "Open link";
  return has.file ? "Open" : "Inspect";
}
