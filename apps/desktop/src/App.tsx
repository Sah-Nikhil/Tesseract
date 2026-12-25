import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  Folder,
  History,
  Inbox,
  Lightbulb,
  FileText,
  Search as SearchIcon,
  Settings as SettingsIcon,
  Trash2,
  Waypoints,
} from "lucide-react";
import { toast } from "sonner";
import type { MatchTerm, TesseractObject } from "@tesseract/shared";
import { formatBadgeCount } from "@tesseract/shared";
import {
  useVaultStatus,
  usePendingInsightsCount,
  useFailedJobsCount,
  useInbox,
  invalidateObjectViews,
  invalidateQueueViews,
} from "./lib/queries";
import * as api from "./lib/api";
import { getSettings } from "./lib/api";
import { coalesceObjectsChanged, invalidateForObjectsChanged } from "./lib/objectsChanged";
import { runHideFlushes } from "./lib/closeFlush";
import { quitWithSaves } from "./lib/quitFlow";
import QuitPrompt from "./components/QuitPrompt";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { keptOnHideToast, markWindowHidden, markWindowShown, setKeptOnHidePresenter } from "./lib/keptOnHide";
import { applyThemePref, getThemePref } from "./lib/theme";
import { checkForUpdatesOnLaunch, installAndRestart, restartEnded } from "./lib/updater";
import { resolveKeymap } from "./lib/shortcuts";
import { useShortcuts, type ShortcutHandlers } from "./lib/use-shortcuts";
import { boardActions } from "./lib/board-actions";
import { graphActions } from "./lib/graph-actions";
import { collectionKey, objectKey } from "./lib/graphIndex";
import { mainViewOf } from "./lib/mainView";
import { useVaultSync } from "./lib/useVaultSync";
import {
  FILE_FILTERS,
  addBookmarkToInbox,
  addBoxToInbox,
  addCanvasToInbox,
  addFilesTo,
  type FileKind,
} from "./lib/addToInbox";
import { defaultSpot, pasteToInbox } from "./lib/inbox-paste";
import { popUndo, pushUndo } from "./lib/undo";
import { EMPTY_DOC } from "./lib/tiptap";
import { AppOnScreen, useEntering } from "./lib/entering";
import FirstRun from "./screens/FirstRun";
import Notes from "./screens/Notes";
import Board from "./screens/Board";
import CustomCanvas from "./screens/CustomCanvas";
import DrawingEditor from "./screens/DrawingEditor";
import MemoView from "./screens/MemoView";
import Folders, { type FoldersView } from "./screens/Folders";
import Graph, { type GraphView } from "./screens/Graph";
import Insights from "./screens/Insights";
import Search from "./screens/Search";
import Timeline, { type TimelineView } from "./screens/Timeline";
import Settings, { type SettingsPage } from "./screens/Settings";
import Trash from "./screens/Trash";
import ErrorBoundary from "./components/ErrorBoundary";
import SearchPopup from "./components/SearchPopup";
import ShortcutsHelp from "./components/ShortcutsHelp";
import TextContextMenu from "./components/TextContextMenu";
import CreateBar, { type CreateNamed, type CreateNow } from "./components/CreateBar";
import SyncGateDialog from "./components/SyncGateDialog";
import PairingApprovalDialog from "./components/PairingApprovalDialog";
import { AiSetupOutcome } from "./components/AiSetup";
import { useRetagRunWatcher } from "./components/RetagProgress";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "./lib/utils";
import { restoreBusyNoteId } from "./lib/restoreBusy";
import { PICTURE_PASS_DELAY_MS, startPicturePass } from "./lib/drawingPicture";
import { backToGraph, popIfTop } from "./lib/routeStack";
import { ShowInGraphContext } from "./lib/showInGraph";
import { configureLinkDrain, drainPendingLinks, startLinkDrainTriggers } from "./lib/linkDrain";

// The left navigation rail. Was `rail.css`, whose four rules were `.rail`,
// `.rail button`, `.rail button span` and two states — expanded here per §4.3 of
// docs/plans/tailwind-consolidation-desktop.md.
//
// `rounded-md` is not an approximation: tokens.css defines `--radius-md` as exactly
// the `calc(var(--radius) - 2px)` the old rule used.
const railButton =
  "flex cursor-pointer flex-col items-center gap-1 rounded-lg border-none bg-transparent px-0 pt-2 pb-1.5 mx-1.5 text-muted-foreground transition-colors duration-100";

// Hover lives on the INACTIVE branch only, and that is load-bearing. In the old
// CSS, `.rail button:hover` and `.rail button.active` had equal specificity, so the
// later-declared `.active` won and an active entry showed no hover feedback.
// Tailwind sorts `hover:` variants *after* base utilities, so applying both would
// invert that and grey out the highlighted entry under the cursor. Same trap as
// Settings' sidebar in Phase 2.
const railButtonActive = "bg-accent-subtle text-accent-text";
const railButtonIdle = "hover:bg-accent hover:text-foreground";

/** The caption under each rail icon. Was `.rail button span`. */
const railLabel = "text-xs leading-[13px] font-medium";

/** v0.31.1: `aria-current` for a rail entry — colour alone doesn't say it's open. */
const current = (active: boolean) => (active ? ("page" as const) : undefined);

/** Numbers each request to open a particular part of Insights (`Route.asked`). */
let insightsAsked = 0;

/**
 * v0.17: routes carry their own parameters, and navigation is a STACK.
 *
 * The old shape was a flat string union plus two single-value slots
 * (`openNoteId`/`openDrawingId`) and no notion of "where did I come from" — so
 * `DrawingEditor`'s Back was hardcoded to the Inbox, which already dumped you on
 * the wrong screen when you opened a drawing from Folders. Once a note can live
 * three levels down (Inbox → Canvas → Canvas), that stops being a papercut.
 */
export type Route =
  | { kind: "board" }
  | { kind: "canvas"; canvasObjectId: string; focusId?: string } // v0.17, ADR-0020; focusId v0.31.1
  | { kind: "notes"; noteId: string | null }
  | { kind: "drawing"; drawingId: string }
  // v0.18: a Voice Memo's transcript + player. v0.31.31: `highlight` = the words a
  // Search result matched, when opened from there.
  | { kind: "memo"; memoId: string; highlight?: MatchTerm[] }
  | { kind: "folders"; view?: FoldersView } // v0.31.24: what was open, for Back
  // `start`: arrive with Background work open, from something that says a job failed, or on the first
  // import to review (v0.40.4). `asked` differs each time, so asking again while already there works.
  | { kind: "insights"; filterObjectId: string | null; start?: "work" | "imports"; asked?: number }
  // v0.27: `page` is optional and defaults to Appearance, so every existing
  // `reset({ kind: "settings" })` — the rail, Alt+5, the failed-jobs toast — keeps
  // behaving exactly as it did.
  | { kind: "settings"; page?: SettingsPage }
  | { kind: "trash" }
  | { kind: "search"; query: string }
  // v0.40.4: `view` is filled in by the screen as it leaves, for Back. A box rather than a value: it holds
  // the scroll position, and a new stack entry per scroll would draw the whole app again.
  | { kind: "timeline"; view: { current: TimelineView | null } }
  // v0.42: `id` tells two Graph entries on one stack apart, so each gets its own view back.
  // `focusId` is what to select on arrival; `view` is what Back restores. v0.42.1: `fresh` is
  // what was just added elsewhere, as graph keys.
  | { kind: "graph"; id: number; focusId?: string; fresh?: string[]; view?: GraphView };

let nextGraphId = 1;
const graphRoute = (at: { focusId?: string; fresh?: string[] } = {}): Route => ({
  kind: "graph",
  id: nextGraphId++,
  ...at,
});

export default function App() {
  const qc = useQueryClient();
  const vault = useVaultStatus();
  const entering = useEntering();
  const [stack, setStackRaw] = useState<Route[]>([{ kind: "board" }]);
  // v0.35 re-check (R2): while a version restore is saving and swapping the note editor,
  // no navigation may replace the Notes screen (`lib/restoreBusy.ts`).
  const setStack = useCallback((next: SetStateAction<Route[]>) => {
    if (restoreBusyNoteId() !== null) return;
    setStackRaw(next);
  }, []);
  const route = stack[stack.length - 1];
  // A memo has no rail entry of its own, so the screen it was opened from stays lit.
  const railKind =
    route.kind === "memo"
      ? ([...stack].reverse().find((r) => r.kind !== "memo")?.kind ?? route.kind)
      : route.kind;
  const onMainView = ["board", "canvas", "graph"].includes(railKind);
  // Opening something *from* a surface pushes, so Back is meaningful...
  const push = (r: Route) => setStack((s) => [...s, r]);
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  // ...but a rail click is top-level navigation and must not accumulate history.
  const reset = (r: Route) => setStack([r]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** v0.42.1: the create bar, and the question it opens on, if any. */
  const [createBar, setCreateBar] = useState<{ start: CreateNamed | null } | null>(null);
  const vaultSync = useVaultSync();
  const pendingInsights = usePendingInsightsCount();
  const failedJobs = useFailedJobsCount();
  const inbox = useInbox();
  const inboxId = inbox.data?.id ?? null;
  // v0.31.23: the toast when a re-tag run ends, whichever screen is open.
  useRetagRunWatcher();

  // Theme: config.json is the source of truth, localStorage is the boot
  // mirror — once settings resolve, config wins over a stale mirror.
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
    enabled: !!vault.data,
  });
  const configTheme = settings.data?.theme;
  useEffect(() => {
    if (configTheme && configTheme !== getThemePref()) applyThemePref(configTheme);
  }, [configTheme]);

  // v0.42.1: the Inbox or the Graph is the main view (Settings → General). It is the screen the
  // app opens on, so nothing is drawn until the setting is known: the other view must not flash
  // up first. If it can't be read, after the retries, the Inbox opens.
  const mainView = mainViewOf(settings.data);
  const graphMain = mainView === "graph";
  const mainViewKnown = !!settings.data || settings.isError;
  const [booted, setBooted] = useState(false);
  useLayoutEffect(() => {
    if (booted || !vault.data || !mainViewKnown) return;
    if (graphMain) setStackRaw([graphRoute()]);
    setBooted(true);
  }, [booted, vault.data, mainViewKnown, graphMain]);
  const goHome = () => reset(graphMain ? graphRoute() : { kind: "board" });
  /** The Inbox itself. With the Graph as main it is a place to come back from, never the top. */
  const openInbox = () =>
    graphMain
      ? setStack((s) => {
          const at = s.map((r) => r.kind).lastIndexOf("board");
          return at === -1 ? [...s, { kind: "board" }] : s.slice(0, at + 1);
        })
      : reset({ kind: "board" });

  // v0.39 (ADR-0057): once the Vault is ready, draw the pictures of drawings that have none or
  // an outdated one, one at a time in the background (`lib/drawingPicture.ts`). A short wait
  // keeps it off the first screen's own loading. Once per app run.
  const vaultReady = !!vault.data;
  useEffect(() => {
    if (!vaultReady) return;
    const t = setTimeout(startPicturePass, PICTURE_PASS_DELAY_MS);
    return () => clearTimeout(t);
  }, [vaultReady]);

  // ADR-0018: silent auto-update check once on launch — surfaces a prompt only
  // if a signed newer release exists on GitHub. No-op in dev (no updater config).
  useEffect(() => {
    void checkForUpdatesOnLaunch();
  }, []);

  // v0.19.7: Sync run from the tray menu. Every other Sync entry point invalidates
  // the query cache from its own caller; this one has no caller here, so without
  // this listener a Board left open would keep showing the pre-Sync canvas — cards
  // still loose that are now filed, boxes at their old size — with no indication.
  //
  // The toast is conditional on Rust NOT having sent an OS notification: it notifies
  // only when the window is hidden, which is exactly when a toast would be invisible.
  // So the outcome is reported exactly once, whichever state the window is in.
  useEffect(() => {
    const un = listen<{ message: string; notified: boolean }>("tray-sync-finished", (e) => {
      invalidateObjectViews(qc);
      void qc.invalidateQueries({ queryKey: ["insightsCount"] });
      // v0.30: the same Sync, so the same queue movement — and this path matters more
      // than the toolbar's, because a tray Sync can finish while the Inbox is mounted
      // behind a hidden window and the pill is the only thing that would ever say so.
      invalidateQueueViews(qc);
      if (!e.payload.notified) toast(e.payload.message);
    });
    return () => void un.then((f) => f());
  }, [qc]);

  // v0.27 (ADR-0042): a phone arriving, leaving, or reporting. Listened for once, at
  // the app root, rather than inside `DeviceSyncPill` — Settings → Phone sync renders
  // the same states from the same `["devices"]` cache, and would otherwise sit on a
  // 30s poll whenever the Inbox happens not to be mounted.
  useEffect(() => {
    const invalidate = () => void qc.invalidateQueries({ queryKey: ["devices"] });
    const subs = [listen("device-presence", invalidate), listen("device-report", invalidate)];
    return () => {
      for (const s of subs) void s.then((un) => un());
    };
  }, [qc]);

  // v0.30.2: the phone-sync listener started, failed, or stopped.
  useEffect(() => {
    const un = listen(api.SERVER_STATUS_EVENT, () => {
      void qc.invalidateQueries({ queryKey: ["server-status"] });
    });
    return () => void un.then((f) => f());
  }, [qc]);

  // v0.35 (ADR-0055 amendment): the phone restored a version. Its History list and every
  // Object view refresh now rather than on the panel's 15 s poll. Since v0.36 the same
  // restore also sends `objects-changed`, which is what an open editor follows.
  useEffect(() => {
    const un = listen<string>(api.NOTE_VERSIONS_CHANGED_EVENT, (e) => {
      void qc.invalidateQueries({ queryKey: ["noteVersions", e.payload] });
      // v0.36 review (P2-3): no `invalidateObjectViews` here. The same restore sends
      // `objects-changed`, which refreshes every Object view once.
      // A markdown Note's wikilinks are queued in Rust and drained below (Amendment 3).
    });
    return () => void un.then((f) => f());
  }, [qc]);

  // v0.35 Amendment 3: drain the pending link-reconcile list — now, every minute, on
  // `note-versions-changed` and on a phone sync report; the toolbar's Sync asks too.
  useEffect(() => {
    const deps = {
      listPending: api.listPendingLinkReconciles,
      getObject: api.getObject,
      reconcilePending: api.reconcilePendingLinks,
      onApplied: () => void qc.invalidateQueries({ queryKey: ["relationships"] }),
    };
    configureLinkDrain(deps);
    const stop = startLinkDrainTriggers(() => void drainPendingLinks(deps), (event, handler) => listen(event, handler));
    return () => {
      stop();
      configureLinkDrain(null);
    };
  }, [qc]);

  // v0.36: the phone changed Objects (a push, an edit, a tag, an attachment, a restore).
  // Every Object view refreshes now, whichever screen is up and whether or not the window
  // has focus. An open note editor follows from its own props (`lib/phoneEdits.ts`).
  useEffect(() => {
    // v0.36 review (P2-3): a burst of events (a phone catching up) is one refresh.
    const burst = coalesceObjectsChanged((ids) => invalidateForObjectsChanged(qc, ids));
    const un = listen<api.ObjectsChangedEvent>(api.OBJECTS_CHANGED_EVENT, (e) => {
      burst.push(e.payload?.ids ?? []);
    });
    return () => {
      burst.cancel();
      void un.then((f) => f());
    };
  }, [qc]);

  // v0.36 fix round 4: Rust held a close (✕, ✕ to the tray, tray Quit, the updater's restart).
  // Let every open editor save first, then finish it. Rust is told once the listener exists —
  // before that it closes at once instead of waiting 2.5 s for nobody. The ONLY listener for
  // `close-requested` and the only caller of `finishClose` (a test checks): editors register
  // with `registerCloseFlush`.
  // Fix round 13 (the user's decision of 2026-11-22: closes run one at a time): Rust announces a
  // close only once the one before it has ended, and each is handled here to its end, one after
  // another, in arrival order (`inbox`: a hide Rust ended early — the window shown again — can
  // still be saving when the next one is announced). Nothing is joined or upgraded.
  useEffect(() => {
    const inbox: api.CloseRequestedEvent[] = [];
    let draining = false;
    const handle = async (req: api.CloseRequestedEvent): Promise<void> => {
      if (req.mode === "hide") {
        // ADR-0055 Amendment 6: what a hide keeps waits for the window to come back.
        markWindowHidden();
        await runHideFlushes().catch(() => undefined);
        await api.finishClose(req.seq).catch((err) => console.warn("[tesseract] finishing the close", err));
        return;
      }
      // Fix round 11: a Close, Quit or Restart waits for every save, with a way out
      // (`lib/quitFlow.ts`); Rust won't force it (acknowledged on arrival).
      const finish = () => api.finishClose(req.seq);
      const outcome = await quitWithSaves(req.mode, {
        finish: req.mode === "restart" ? () => installAndRestart(finish) : finish,
        cancel: () => api.cancelClose(req.seq),
        copy: (text) => writeText(text),
        // Fix round 16: a hidden window comes back for a slow wait or the question.
        reveal: () => api.revealForClose(req.seq),
      });
      if (req.mode === "restart") restartEnded(outcome);
    };
    const drain = async (): Promise<void> => {
      if (draining) return;
      draining = true;
      try {
        for (let req = inbox.shift(); req; req = inbox.shift()) {
          await handle(req).catch((err) => console.warn("[tesseract] handling the close", err));
        }
      } finally {
        draining = false;
      }
    };
    const un = listen<api.CloseRequestedEvent>(api.CLOSE_REQUESTED_EVENT, (e) => {
      if (e.payload.mode !== "hide") void api.closeAck(e.payload.seq).catch(() => undefined);
      inbox.push(e.payload);
      void drain();
    });
    void un.then(() => api.closeListenerReady()).catch(() => undefined);
    return () => void un.then((f) => f());
  }, []);

  // v0.36 (ADR-0055 Amendment 6): the window is back from the tray. For each note whose
  // typing a hide kept over a phone change, offer the phone's version.
  // Fix round 6 (review r5, P2-1): an entry recorded while the window is already back (tray
  // Open during the hide's save) is shown at once, through the same presenter.
  useEffect(() => {
    setKeptOnHidePresenter((entry) => {
      const notes = qc.getQueryData<TesseractObject[]>(["objects", "note"]) ?? [];
      keptOnHideToast(qc, entry, (id) => notes.find((n) => n.id === id)?.title ?? null);
    });
    const un = listen(api.WINDOW_SHOWN_EVENT, () => markWindowShown());
    return () => {
      setKeptOnHidePresenter(null);
      void un.then((f) => f());
    };
  }, [qc]);

  // v0.36 review (P3-2): the phone dismissed an insight. The Insights list has no poll, so
  // without this a dismissed card stayed up and approving it failed.
  useEffect(() => {
    const un = listen<string>(api.INSIGHTS_CHANGED_EVENT, () => {
      void qc.invalidateQueries({ queryKey: ["insights"] });
      void qc.invalidateQueries({ queryKey: ["insightsCount"] });
    });
    return () => void un.then((f) => f());
  }, [qc]);

  // v0.31.11 (ADR-0050): the phone changed a setting (the transcription mode). Every
  // pane reads `["settings"]`, so an open Settings screen shows the new value at once.
  useEffect(() => {
    const un = listen(api.SETTINGS_CHANGED_EVENT, () => {
      void qc.invalidateQueries({ queryKey: ["settings"] });
      // v0.37.1 (ADR-0060, 2026-12-10): the phone's change of the Hindi script re-derived memo
      // transcripts in Rust; every open list and memo reads them again. Rare, so all of them.
      void qc.invalidateQueries();
    });
    return () => void un.then((f) => f());
  }, [qc]);

  // v0.20.5: a drain left new permanently-failed jobs behind. Same contract as the
  // tray listener above and for the same reason — Rust notifies only when the window
  // is hidden and reports that in `notified`, so the outcome is delivered exactly
  // once whichever state the window is in. A hidden window still runs its webview,
  // so without the flag a toast would sit here unseen and greet the user later.
  //
  // The cache invalidation runs unconditionally: `notifyJobFailures` silences the
  // interruption, never the record, and the rail badge is the record.
  //
  // `setStack` rather than `reset` so the effect closes over nothing but the stable
  // state setter.
  useEffect(() => {
    const un = listen<api.JobsFailedEvent>(api.JOBS_FAILED_EVENT, (e) => {
      void qc.invalidateQueries({ queryKey: ["failedJobsCount"] });
      void qc.invalidateQueries({ queryKey: ["failedJobs"] });
      void qc.invalidateQueries({ queryKey: ["queueSummary"] });
      // Already delivered as an OS notification (window was hidden) — a toast here
      // would be waiting for the user next time they open the window.
      if (e.payload.notified) return;
      const n = e.payload.count;
      // v0.30 (D3): Insights → Background work, not Settings → Job queue. The page
      // this pointed at is deleted. Note it never carried a `page` value even while
      // that page existed — the "Open" action landed on Appearance and left the user
      // to find the queue, which is the trip to the queue this action exists to save.
      toast.warning(
        n === 1 ? "A background job failed" : `${n} background jobs failed`,
        {
          description: "Insights → Background work has the reason.",
          action: {
            label: "Open",
            onClick: () => setStack([{ kind: "insights", filterObjectId: null, start: "work", asked: ++insightsAsked }]),
          },
        },
      );
    });
    return () => void un.then((f) => f());
  }, [qc, setStack]);

  // One-tap AI setup: where its offer and its outcome toasts send the user. Stable, so
  // `AiSetupOutcome`'s effect does not re-run on every render.
  const openModelSettings = useCallback(() => setStack([{ kind: "settings", page: "models" }]), [setStack]);

  // v0.31.24: Folders reports what it shows, and the top stack entry keeps it, so Back
  // from a note opened inside a Collection returns to that Collection, not the root.
  // Stable (`useCallback`) because Folders calls it from an effect.
  const rememberFoldersView = useCallback((view: FoldersView) => {
    setStack((s) => {
      const top = s[s.length - 1];
      if (top?.kind !== "folders") return s;
      return [...s.slice(0, -1), { kind: "folders", view }];
    });
  }, [setStack]);
  // v0.31.25: the rail (or Alt+3) opens Folders on its start page even while Folders is
  // already showing a Collection. Resetting the route alone kept the same screen, and with
  // it the open Collection; a new key mounts it fresh. Back still uses `route.view`.
  const [foldersKey, setFoldersKey] = useState(0);
  const openFoldersRoot = () => {
    reset({ kind: "folders" });
    setFoldersKey((k) => k + 1);
  };
  // v0.40.4: the same for the Timeline, whose view is its filter and its place.
  const [timelineKey, setTimelineKey] = useState(0);
  const openTimeline = () => {
    reset({ kind: "timeline", view: { current: null } });
    setTimelineKey((k) => k + 1);
  };

  // v0.42: the Graph hands over its view as it closes, by whichever way it is left. By then
  // another entry may be on top, so it is found by id rather than by position.
  const rememberGraphView = useCallback((id: number, view: GraphView) => {
    setStack((s) =>
      s.some((r) => r.kind === "graph" && r.id === id)
        ? s.map((r) => (r.kind === "graph" && r.id === id ? { ...r, view } : r))
        : s,
    );
  }, [setStack]);
  const showInGraph = useCallback((id: string) => setStack((s) => [...s, graphRoute({ focusId: id })]), [setStack]);
  const graphBelow = backToGraph(stack);

  // v0.7 §5.4: Inspector's "Suggestions" row jumps here, filtered to the Object.
  const openInsightsFor = (id: string) => push({ kind: "insights", filterObjectId: id });

  // v0.13 D9: the sync-gate dialog's "Review now" and the import summary dialog's
  // "Review placements" both jump to an unfiltered Insights feed.
  const openInsightsAt = (start: "work" | "imports") =>
    push({ kind: "insights", filterObjectId: null, start, asked: ++insightsAsked });
  const openImports = () => {
    // A list from before the import would open on something else: Insights picks its first one once.
    qc.removeQueries({ queryKey: ["insights"] });
    openInsightsAt("imports");
  };

  // v0.17: these PUSH rather than replace, so Back returns to the surface you came
  // from — the Inbox, a Folder, or a Custom Canvas three levels down. Previously
  // `openFromNote` always landed you in Notes with no route back.
  const openFromNote = (id: string) => push({ kind: "notes", noteId: id });
  const openFromDrawing = (id: string) => push({ kind: "drawing", drawingId: id });
  const openCanvas = (canvasObjectId: string) => push({ kind: "canvas", canvasObjectId });
  // v0.18: a voice memo opens like a note rather than falling through to the OS
  // default audio player, which is where a double-click used to land.
  const openMemo = (id: string, highlight?: MatchTerm[]) => push({ kind: "memo", memoId: id, highlight });

  const submitSearch = (query: string) => {
    setSearchOpen(false);
    push({ kind: "search", query });
  };

  // Popup click: note/drawing open directly; anything else jumps to the Search
  // screen keyed on its own title (near-certain top hit there, with Inspector).
  // v0.42.1: on the Graph it moves to the result's point instead, whatever it is.
  const openFromPopup = async (o: TesseractObject) => {
    setSearchOpen(false);
    const graph = graphActions();
    if (graph) return graph.arrive([objectKey(o.id)]);
    if (o.type === "custom_canvas") openCanvas(o.id); // v0.17: opens directly, like a note
    else if (o.type === "note") {
      // v0.31.1: a note that lives on a Custom Canvas opens on that canvas, centred and
      // flashed, with its breadcrumb — not in the Notes editor with no way back to it.
      const host = o.canvasId && o.canvasId !== inboxId ? await api.canvasHostObject(o.canvasId).catch(() => null) : null;
      if (host) push({ kind: "canvas", canvasObjectId: host, focusId: o.id });
      else openFromNote(o.id);
    }
    else if (o.type === "canvas_drawing") openFromDrawing(o.id);
    else if (o.type === "voice_memo") openMemo(o.id); // v0.18
    else submitSearch(o.title ?? o.aiTitle ?? "");
  };

  const openCollectionFromPopup = (id: string) => {
    setSearchOpen(false);
    const graph = graphActions();
    if (graph) return graph.arrive([collectionKey(id)]);
    push({ kind: "folders", view: { tab: "folders", selection: { kind: "collection", id } } });
    // Folders reads the view it is given only when it mounts, and it may be the screen already.
    setFoldersKey((k) => k + 1);
  };

  // --- v0.16: keyboard shortcuts -------------------------------------------

  // Overrides live in config.json; everything else falls back to the shipped
  // defaults, so this recomputes only when the user actually rebinds something.
  const keymap = useMemo(() => resolveKeymap(settings.data?.shortcuts), [settings.data?.shortcuts]);

  // Fallback create paths, used when the Board isn't the live screen (it has a
  // better one — viewport-centred, auto-filing into a box under the spawn point).
  const createNoteAnywhere = async () => {
    // v0.18.3: `defaultSpot` spirals to a slot no card is on, replacing the
    // random-jitter-in-a-120px-box that guaranteed overlap between 240px cards.
    const spot = inboxId ? await defaultSpot(inboxId) : null;
    const o = await api.createObject({
      type: "note",
      title: null,
      content: JSON.stringify(EMPTY_DOC),
      source: "note_editor",
      canvasId: inboxId,
      canvasX: spot?.x ?? 100,
      canvasY: spot?.y ?? 100,
    });
    invalidateObjectViews(qc);
    pushUndo({
      route: "notes",
      label: "New note",
      objectId: o.id,
      undo: async () => {
        await api.deleteObject(o.id);
        invalidateObjectViews(qc);
      },
    });
    openFromNote(o.id);
  };

  const createDrawingAnywhere = async () => {
    const spot = inboxId ? await defaultSpot(inboxId) : null;
    const o = await api.createObject({
      type: "canvas_drawing",
      title: "Drawing",
      content: "[]",
      source: "inbox",
      canvasId: inboxId,
      canvasX: spot?.x ?? 100,
      canvasY: spot?.y ?? 100,
    });
    invalidateObjectViews(qc);
    openFromDrawing(o.id);
  };

  // A canvas has a better create path when it's live (viewport-centred spawn + v0.15.3
  // auto-filing). Branch on the registration explicitly rather than on the call's return
  // value — a `void`-returning action would otherwise fall through and create a second Object.
  const newNote = () => {
    const board = boardActions();
    return board ? board.newNote() : createNoteAnywhere();
  };
  const newDrawing = () => {
    const board = boardActions();
    return board ? board.newDrawing() : createDrawingAnywhere();
  };

  // --- v0.42.1: the create bar ----------------------------------------------

  /** Says what was added and leads to it: the Graph moves there itself, other screens offer to. */
  const showAdded = (keys: string[], message: string) => {
    const graph = graphActions();
    if (graph) {
      graph.arrive(keys);
      toast(message);
    } else {
      toast(message, {
        action: { label: "Show", onClick: () => setStack((s) => [...s, graphRoute({ fresh: keys })]) },
      });
    }
  };

  const undoAdded = (ids: string[], label: string) =>
    pushUndo({
      route: route.kind,
      label,
      objectId: ids.length === 1 ? ids[0] : undefined,
      undo: async () => {
        for (const id of ids) await api.deleteObject(id);
        invalidateObjectViews(qc);
      },
    });

  const addFiles = async (kind: FileKind) => {
    const picked = await openDialog({ multiple: true, filters: FILE_FILTERS[kind] });
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    if (!paths.length) return;
    if (!inboxId) throw new Error("the Inbox hasn't loaded yet");
    const board = boardActions();
    const named = (n: number) => (n === 1 ? (kind === "pdf" ? "PDF" : "image") : `${n} ${kind === "pdf" ? "PDFs" : "images"}`);
    const progress = paths.length > 1 ? toast.loading(`Adding ${named(paths.length)}…`) : undefined;
    const { ids, failed } = await (board ? board.addFiles(paths) : addFilesTo(inboxId, paths));
    if (progress !== undefined) toast.dismiss(progress);
    if (ids.length) {
      invalidateObjectViews(qc);
      undoAdded(ids, `Add ${named(ids.length)}`);
      // An open canvas shows the new cards itself.
      if (board) toast(`Added ${named(ids.length)}`);
      else showAdded(ids.map(objectKey), `Added ${named(ids.length)}`);
    }
    if (failed.length) {
      const name = failed[0].path.split(/[\\/]/).pop();
      toast.error(failed.length === 1 ? `Couldn’t add ${name}` : `Couldn’t add ${failed.length} files`, {
        description: failed[0].error,
        duration: Infinity,
      });
    }
  };

  const addNamed = async (what: CreateNamed, value: string) => {
    const board = boardActions();
    if (board) {
      if (what === "bookmark") return board.addBookmark(value);
      return what === "canvas" ? board.addCanvas(value) : board.addBox(value);
    }
    if (!inboxId) throw new Error("the Inbox hasn't loaded yet");
    if (what === "box") {
      const id = await addBoxToInbox(inboxId, value);
      invalidateObjectViews(qc);
      pushUndo({
        route: route.kind,
        label: "New box",
        objectId: id,
        undo: async () => {
          await api.deleteCollection(id, false);
          invalidateObjectViews(qc);
        },
      });
      showAdded([collectionKey(id)], "Added box");
      return;
    }
    const id = await (what === "bookmark" ? addBookmarkToInbox : addCanvasToInbox)(inboxId, value);
    invalidateObjectViews(qc);
    undoAdded([id], `New ${what}`);
    showAdded([objectKey(id)], `Added ${what}`);
  };

  /** Closes the bar, then runs it. A failure is said, never swallowed. */
  const runFromBar = (what: string, run: () => unknown) => {
    setCreateBar(null);
    void Promise.resolve()
      .then(run)
      .catch((e) => toast.error(`Couldn’t add the ${what}: ${String(e)}`));
  };
  const pickFromBar = (what: CreateNow) => {
    if (what === "sync") {
      setCreateBar(null);
      void vaultSync.sync();
    } else if (what === "note") runFromBar(what, newNote);
    else if (what === "drawing") runFromBar(what, newDrawing);
    else runFromBar(what === "pdf" ? "PDF" : what, () => addFiles(what));
  };

  // v0.17: keyboard nav is top-level nav, so it RESETS the stack exactly like a
  // rail click — otherwise Alt+1..6 would silently pile up history.
  const handlers: ShortcutHandlers = {
    "nav.board": goHome,
    "nav.notes": () => reset({ kind: "notes", noteId: null }),
    "nav.folders": openFoldersRoot,
    "nav.timeline": openTimeline,
    // Full feed, not a stale filter — same rule as the rail click.
    "nav.insights": () => reset({ kind: "insights", filterObjectId: null }),
    "nav.trash": () => reset({ kind: "trash" }),
    "nav.settings": () => reset({ kind: "settings" }),
    "search.open": () => setSearchOpen(true),
    "help.shortcuts": () => setHelpOpen((v) => !v),
    // v0.42.1: with the Graph as the main view there is no top bar to reach for, so Ctrl+N
    // offers everything it holds, on every screen.
    "create.note": () => (graphMain ? setCreateBar({ start: null }) : newNote()),
    "create.drawing": newDrawing,
    // Board-only: there's no viewport to spawn into anywhere else. Says so rather
    // than no-op'ing silently — KNOWN_ISSUES § v0.16 flagged the silence as the
    // thing most likely to read as broken.
    "create.box": () => {
      const board = boardActions();
      if (board) board.newBox();
      else if (graphMain) setCreateBar({ start: "box" });
      else toast("New box works on the Inbox board");
    },
    "create.bookmark": () => {
      const board = boardActions();
      if (board) board.newBookmark();
      else if (graphMain) setCreateBar({ start: "bookmark" });
      else toast("New bookmark works on the Inbox board");
    },
    "edit.undo": async () => {
      const label = await popUndo(route.kind);
      if (label) toast(`Undid: ${label}`);
      else toast("Nothing to undo here");
    },
  };

  useShortcuts(handlers, keymap, !!vault.data);

  // D3: paste is driven by the native `paste` event, not by a keydown binding —
  // that's the only way the clipboard's contents (images included) reach the page.
  // Lives here rather than in Board.tsx so Ctrl+V works from every screen; the
  // Board still owns the placement when it's the live screen.
  useEffect(() => {
    if (!inboxId) return;
    const onPaste = async (e: ClipboardEvent) => {
      // The note editor and every text field keep their own paste (D6).
      const el = e.target as HTMLElement | null;
      if (el?.isContentEditable || ["INPUT", "TEXTAREA"].includes(el?.tagName ?? "")) return;

      const data = e.clipboardData;
      if (!data) return;

      const board = boardActions();
      let result;
      try {
        result = board
          ? await board.pasteAt(data)
          : await pasteToInbox(data, await defaultSpot(inboxId));
      } catch (err) {
        toast.error(`Paste failed: ${String(err)}`);
        return;
      }
      if (!result) return; // nothing usable on the clipboard — leave the native paste alone
      e.preventDefault();
      invalidateObjectViews(qc);

      // v0.18.3: the link was already on the target canvas, so nothing was
      // created and `result.id` is a card the user already owns. The undo below
      // MUST NOT run for it — soft-deleting a pre-existing Bookmark because
      // Ctrl+V was pressed twice is exactly the kind of silent loss undo exists
      // to prevent. The only thing that can need undoing here is the comment.
      if (result.duplicate) {
        const { commentUpdated, previousComment } = result.duplicate;
        if (commentUpdated) {
          pushUndo({
            route: route.kind,
            label: "Link comment",
            objectId: result.id,
            undo: async () => {
              await api.setBookmarkComment(result.id, previousComment);
              invalidateObjectViews(qc);
            },
          });
        }
        const where = board ? "already here" : "already in the Inbox";
        toast(
          commentUpdated ? `Link ${where} — comment updated` : `Link ${where}`,
          board
            ? undefined
            : {
                action: {
                  label: "View",
                  onClick: () => (graphMain ? showInGraph(result.id) : reset({ kind: "board" })),
                },
              },
        );
        return;
      }

      pushUndo({
        route: route.kind,
        label: `Paste ${result.label}`,
        objectId: result.id,
        undo: async () => {
          await api.deleteObject(result.id);
          invalidateObjectViews(qc);
        },
      });
      // The Board shows the new card immediately; everywhere else needs a way in.
      if (board) toast(`Pasted ${result.label}`);
      else if (graphMain) showAdded([objectKey(result.id)], `Pasted ${result.label}`);
      else
        toast(`Pasted ${result.label} to Inbox`, {
          action: { label: "View", onClick: () => reset({ kind: "board" }) },
        });
    };
    // `onPaste` is async and handles its own errors (the try/catch above), but the
    // DOM discards whatever a listener returns — so registering it directly meant
    // any rejection that ever escaped became an unhandled one. The wrapper makes
    // "the result is deliberately dropped" explicit, and `listener` is a stable
    // reference so `removeEventListener` still matches.
    const listener = (e: ClipboardEvent) => void onPaste(e);
    window.addEventListener("paste", listener);
    return () => window.removeEventListener("paste", listener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxId, route.kind, graphMain]);

  if (vault.isLoading) return <p className="p-4">Loading…</p>;
  // v0.43: first run stays until its way into the app has faded it out.
  if (!vault.data || entering?.phase === "fade") return <FirstRun />;
  if (!booted) return <p className="p-4">Loading…</p>;

  // v0.42.1: over every screen, the Drawing editor included.
  const createLayer = (
    <>
      {createBar && (
        <CreateBar
          start={createBar.start}
          syncing={vaultSync.syncing}
          shortcuts={{
            drawing: keymap["create.drawing"],
            bookmark: keymap["create.bookmark"],
            box: keymap["create.box"],
          }}
          offers={boardActions()?.offers() ?? { place: "the Inbox", canvas: true, box: true }}
          onClose={() => setCreateBar(null)}
          onPick={pickFromBar}
          onNamed={(what, value) => runFromBar(what, () => addNamed(what, value))}
        />
      )}
      <SyncGateDialog sync={vaultSync} onReview={openImports} />
    </>
  );

  // The drawing editor is a full-screen surface (no rail). v0.17: Back now pops the
  // stack instead of hardcoding the Inbox — opening a drawing from Folders (or from
  // a Custom Canvas) used to dump you on the Board.
  // v0.39: with the quit question and the toasts, which the main layout below mounts. Since the
  // Drawing editor joined the close flush, a quit from here can wait and ask; without its prompt
  // the question was invisible (and its save-failure toasts never showed).
  if (route.kind === "drawing")
    return (
      <>
        {/* Fix round 1 (review P1-3): keyed, so opening another drawing from this one mounts a
            new editor (and a new saver) instead of pointing the old one at the new id. */}
        {/* Fix round 3 (review r2 F5): its Back pops this route only, checked in the updater. */}
        <DrawingEditor key={route.drawingId} drawingId={route.drawingId} onBack={() => setStack(popIfTop<Route>(route))} />
        {createLayer}
        <QuitPrompt />
        <Toaster position="bottom-center" />
      </>
    );

  return (
    // overflow:hidden — the app shell is a fixed 100vh viewport (screens own their
    // internal scroll). It also masks the Inspector's slide-in-from-right: without it
    // the panel's brief 16px overshoot past the right edge spawned a transient
    // horizontal scrollbar, whose appear/disappear shifted the whole layout (the
    // "bounce"). Clipped here, the panel just emerges cleanly from the edge.
    <div style={{ display: "flex", height: "100vh", overflow: "hidden" }}>
      {/* data-tip-side: TooltipLayer opens the rail's tooltips to the right, where they
          cover the canvas instead of the next rail entry. */}
      <nav
        className="flex w-[68px] shrink-0 flex-col gap-0.5 border-r border-border bg-background px-0 py-2"
        data-tip-side="right"
      >
        {/* v0.42.1: the main view, Inbox or Graph. The other has no entry of its own; it and a
            Custom Canvas are reached from here, so this one stays lit while you're on them. */}
        <button
          className={cn(railButton, onMainView ? railButtonActive : railButtonIdle)}
          onClick={goHome}
          // v0.31.1: say which screen is open, not only show it in colour.
          aria-current={current(onMainView)}
          title={graphMain ? "Graph" : "Inbox (bulletin board)"}
        >
          {graphMain ? <Waypoints size={18} /> : <Inbox size={18} />}
          <span className={railLabel}>{graphMain ? "Graph" : "Inbox"}</span>
        </button>
        <button
          className={cn(railButton, railKind === "notes" ? railButtonActive : railButtonIdle)}
          onClick={() => reset({ kind: "notes", noteId: null })}
          aria-current={current(railKind === "notes")}
          title="Notes"
        >
          <FileText size={18} />
          <span className={railLabel}>Notes</span>
        </button>
        <button
          className={cn(railButton, railKind === "folders" ? railButtonActive : railButtonIdle)}
          onClick={openFoldersRoot}
          aria-current={current(railKind === "folders")}
          title="Folders & Tags"
        >
          <Folder size={18} />
          <span className={railLabel}>Folders</span>
        </button>
        <button
          className={cn(railButton, railKind === "timeline" ? railButtonActive : railButtonIdle)}
          onClick={openTimeline}
          aria-current={current(railKind === "timeline")}
          title="Timeline"
        >
          <History size={18} />
          <span className={railLabel}>Timeline</span>
        </button>
        {/* The button opens the popup; Enter in the popup leads to the results screen. */}
        <button
          className={cn(railButton, railKind === "search" ? railButtonActive : railButtonIdle)}
          onClick={() => setSearchOpen(true)}
          title={`Search (${keymap["search.open"]})`}
        >
          <SearchIcon size={18} />
          <span className={railLabel}>Search</span>
        </button>
        <button
          className={cn(railButton, railKind === "insights" ? railButtonActive : railButtonIdle)}
          // nav click ⇒ full feed, not a stale filter
          onClick={() => reset({ kind: "insights", filterObjectId: null })}
          aria-current={current(railKind === "insights")}
          title={
            failedJobs.data
              ? `Insights — ${failedJobs.data} background job${failedJobs.data === 1 ? "" : "s"} failed`
              : "Insights"
          }
          style={{ position: "relative" }}
        >
          <Lightbulb size={18} />
          <span className={railLabel}>Insights</span>
          {/* v0.7 D9: pending-count badge, no toasts/popups.

              v0.30 (ADR-0045, D5): and now the *only* badge on the rail. The gear
              carried a second one of the same shape, with the v0.20.5 comment above
              it conceding in writing that it had "the Insights badge's shape but not
              its meaning" — a compensation for the job queue living on a screen
              nobody opens. The queue is on Insights now, so one badge can carry both
              meanings by precedence: broken outranks waiting.

              Deliberately NOT a sum. Four failed jobs plus three suggestions is a
              seven that describes nothing, and the two counts must never add. */}
          {!!(failedJobs.data || pendingInsights.data) && (
            <span
              // v0.31.15: past 99 the badge reads "99+"; the exact count is the tooltip.
              title={String(failedJobs.data || pendingInsights.data)}
              style={{
                position: "absolute",
                top: 1,
                // "99+" is twice as wide; further right, it still leaves the bulb showing.
                right: (failedJobs.data || pendingInsights.data || 0) > 99 ? 1 : 6,
                background: failedJobs.data ? "var(--warn)" : "var(--primary)",
                color: "var(--primary-foreground)",
                borderRadius: 999,
                fontSize: "var(--text-xs)",
                fontWeight: 600,
                fontVariantNumeric: "tabular-nums",
                lineHeight: "14px",
                minWidth: 14,
                height: 14,
                padding: "0 0.1875rem",
                boxShadow: "0 0 0 1.5px var(--background)",
                textAlign: "center",
              }}
            >
              {formatBadgeCount(failedJobs.data || pendingInsights.data || 0)}
            </span>
          )}
        </button>
        <button
          className={cn(railButton, railKind === "settings" ? railButtonActive : railButtonIdle)}
          onClick={() => reset({ kind: "settings" })}
          aria-current={current(railKind === "settings")}
          title="Settings"
        >
          <SettingsIcon size={18} />
          <span className={railLabel}>Settings</span>
          {/* v0.30 (D5): the failed-job badge that sat here is gone, and so is the
              `position: relative` that anchored it. v0.20.5 put it on the gear
              because the queue lived behind Settings → Job queue and a permanent
              failure was otherwise invisible; that page no longer exists, and the
              Insights badge above carries the count. */}
        </button>
        {/* v0.8.5 §5.2: small, bottom of the rail. `marginTop: auto` stays inline —
            it is this button's own position in the flex column, not rail chrome. */}
        <button
          className={cn(railButton, railKind === "trash" ? railButtonActive : railButtonIdle)}
          onClick={() => reset({ kind: "trash" })}
          aria-current={current(railKind === "trash")}
          title="Trash"
          style={{ marginTop: "auto" }}
        >
          <Trash2 size={18} />
          <span className={railLabel}>Trash</span>
        </button>
      </nav>
      <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
        {/* Without the Graph's saved view: it is written as that screen unmounts, so a Graph that
            crashed would clear its own error and crash again, forever. */}
        <ErrorBoundary resetKey={JSON.stringify(route.kind === "graph" ? { ...route, view: undefined } : route)}>
        <ShowInGraphContext.Provider value={showInGraph}>
        {route.kind === "board" ? (
          <Board
            onOpenNote={openFromNote}
            onOpenDrawing={openFromDrawing}
            onOpenCanvas={openCanvas}
            onOpenMemo={openMemo}
            onOpenInsights={openInsightsFor}
            onOpenBackgroundWork={() => openInsightsAt("work")}
            onOpenPhoneSettings={() => reset({ kind: "settings", page: "sync" })}
            syncing={vaultSync.syncing}
            onSync={() => vaultSync.sync()}
          />
        ) : route.kind === "memo" ? (
          // v0.18: keyed, so pushing a second memo (e.g. from the Inspector's
          // backlinks) remounts rather than reusing the first one's state.
          <MemoView
            key={route.memoId}
            memoId={route.memoId}
            highlight={route.highlight}
            onBack={pop}
            onOpenInsights={openInsightsFor}
          />
        ) : route.kind === "canvas" ? (
          // v0.17: full-screen, but WITH the rail — a Custom Canvas is a browsing
          // surface, not a modal editor like DrawingEditor.
          <CustomCanvas
            key={route.canvasObjectId}
            canvasObjectId={route.canvasObjectId}
            focusId={route.focusId}
            // The path to the Inbox is there already; this is for coming from anywhere else.
            onBack={stack.length > 1 && stack[stack.length - 2].kind !== "board" ? pop : undefined}
            onOpenNote={openFromNote}
            onOpenDrawing={openFromDrawing}
            onOpenCanvas={openCanvas}
            onOpenMemo={openMemo}
            onOpenInsights={openInsightsFor}
            onNavigateToCanvas={(id) =>
              // Breadcrumb click: rewind to that ancestor rather than pushing a
              // duplicate entry, so Back keeps walking outward.
              setStack((s) => {
                const i = s.findIndex(
                  (r) => r.kind === "canvas" && r.canvasObjectId === id,
                );
                return i >= 0 ? s.slice(0, i + 1) : [...s, { kind: "canvas", canvasObjectId: id }];
              })
            }
            onNavigateToBoard={openInbox}
          />
        ) : route.kind === "settings" ? (
          <Settings onNavigateToInsights={openImports} initialPage={route.page} />
        ) : route.kind === "insights" ? (
          <Insights key={route.asked ?? "feed"} filterObjectId={route.filterObjectId} start={route.start} />
        ) : route.kind === "trash" ? (
          <Trash />
        ) : route.kind === "folders" ? (
          <Folders
            key={foldersKey}
            onOpenNote={openFromNote}
            onOpenCanvas={openCanvas}
            onOpenDrawing={openFromDrawing}
            onOpenMemo={openMemo}
            initialView={route.view}
            onViewChange={rememberFoldersView}
          />
        ) : route.kind === "timeline" ? (
          <Timeline
            key={timelineKey}
            view={route.view}
            onOpenNote={openFromNote}
            onOpenCanvas={openCanvas}
            onOpenDrawing={openFromDrawing}
            onOpenMemo={openMemo}
          />
        ) : route.kind === "graph" ? (
          <Graph
            key={route.id}
            home={
              graphMain
                ? {
                    onAdd: () => setCreateBar({ start: null }),
                    addCombo: keymap["create.note"],
                    onSync: () => void vaultSync.sync(),
                    syncing: vaultSync.syncing,
                    onOpenPhoneSettings: () => reset({ kind: "settings", page: "sync" }),
                  }
                : undefined
            }
            covered={searchOpen || createBar !== null}
            fresh={route.fresh}
            focusId={route.focusId}
            initialView={route.view}
            onBack={stack.length > 1 ? pop : undefined}
            onLeave={(view) => rememberGraphView(route.id, view)}
            onOpenNote={openFromNote}
            onOpenCanvas={openCanvas}
            onOpenDrawing={openFromDrawing}
            onOpenMemo={openMemo}
            onOpenInbox={() => push({ kind: "board" })}
            onOpenCollection={(id) =>
              push({ kind: "folders", view: { tab: "folders", selection: { kind: "collection", id } } })
            }
            onOpenInsights={openInsightsFor}
          />
        ) : route.kind === "search" ? (
          <Search
            key={route.query}
            initialQuery={route.query}
            onOpenNote={openFromNote}
            onOpenCanvas={openCanvas}
            onOpenDrawing={openFromDrawing}
            onOpenMemo={openMemo}
          />
        ) : (
          // v0.31.16: Back only when something was opened onto the stack; from the
          // rail, Notes is a top-level screen with nowhere to go back to.
          <Notes
            openNoteId={route.noteId}
            onOpenInsights={openInsightsFor}
            onBack={stack.length > 1 ? pop : undefined}
          />
        )}
        </ShowInGraphContext.Provider>
        </ErrorBoundary>
        {/* v0.42: the Inbox, a Custom Canvas and Folders have no Back, so one opened from the
            Graph, however many levels ago, had no way to return to the same view. Bottom centre
            is clear on all three. */}
        {graphBelow && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setStack(graphBelow)}
            className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 bg-popover shadow-md hover:bg-accent dark:bg-popover dark:hover:bg-accent"
          >
            <ArrowLeft /> Back to Graph
          </Button>
        )}
      </div>

      {searchOpen && (
        <SearchPopup onClose={() => setSearchOpen(false)} onOpenObject={(o) => void openFromPopup(o)} onOpenCollection={openCollectionFromPopup} onSubmit={submitSearch} inGraph={graphActions() !== null} />
      )}
      <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} keymap={keymap} mainView={mainView} />
      {createLayer}
      {/* v0.20: one global right-click menu for every text field and the note editor,
          replacing the WebView menu `native-menu.ts` suppresses. */}
      <TextContextMenu />
      <QuitPrompt />
      {/* v0.21 (ADR-0032): a phone can ask to pair while any screen is open — or
          while none is, since v0.19.7 lets the app run hidden in the tray. Mounted
          here for the same reason TextContextMenu is: it belongs to the app, not to
          a screen. The Rust side shows the window before emitting. */}
      <PairingApprovalDialog />
      {/* One-tap AI setup (Windows): says how a run ended, whichever screen is open. */}
      <AiSetupOutcome onOpenSettings={openModelSettings} />
      <Toaster position="bottom-center" />
      <AppOnScreen />
    </div>
  );
}
