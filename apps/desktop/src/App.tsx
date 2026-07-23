import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Folder,
  History,
  Inbox,
  Lightbulb,
  NotebookPen,
  Search as SearchIcon,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { TesseractObject } from "@tesseract/shared";
import { useVaultStatus, usePendingInsightsCount, useInbox, invalidateObjectViews } from "./lib/queries";
import * as api from "./lib/api";
import { getSettings } from "./lib/api";
import { applyThemePref, getThemePref } from "./lib/theme";
import { checkForUpdatesOnLaunch } from "./lib/updater";
import { resolveKeymap } from "./lib/shortcuts";
import { useShortcuts, type ShortcutHandlers } from "./lib/use-shortcuts";
import { boardActions } from "./lib/board-actions";
import { defaultSpot, pasteToInbox } from "./lib/inbox-paste";
import { popUndo, pushUndo } from "./lib/undo";
import { EMPTY_DOC } from "./lib/tiptap";
import FirstRun from "./screens/FirstRun";
import Notes from "./screens/Notes";
import Board from "./screens/Board";
import DrawingEditor from "./screens/DrawingEditor";
import Folders from "./screens/Folders";
import Insights from "./screens/Insights";
import Search from "./screens/Search";
import Timeline from "./screens/Timeline";
import Settings from "./screens/Settings";
import Trash from "./screens/Trash";
import SearchPopup from "./components/SearchPopup";
import ShortcutsHelp from "./components/ShortcutsHelp";
import { Toaster } from "@/components/ui/sonner";
import "./rail.css";

export type Route =
  | "board"
  | "notes"
  | "drawing"
  | "folders"
  | "insights"
  | "settings"
  | "trash"
  | "search"
  | "timeline";

export default function App() {
  const qc = useQueryClient();
  const vault = useVaultStatus();
  const [route, setRoute] = useState<Route>("board");
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [openDrawingId, setOpenDrawingId] = useState<string | null>(null);
  const [insightsFilterId, setInsightsFilterId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const pendingInsights = usePendingInsightsCount();
  const inbox = useInbox();
  const inboxId = inbox.data?.id ?? null;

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

  // ADR-0018: silent auto-update check once on launch — surfaces a prompt only
  // if a signed newer release exists on GitHub. No-op in dev (no updater config).
  useEffect(() => {
    void checkForUpdatesOnLaunch();
  }, []);

  // v0.7 §5.4: Inspector's "Suggestions" row jumps here, filtered to the Object.
  const openInsightsFor = (id: string) => {
    setInsightsFilterId(id);
    setRoute("insights");
  };

  // v0.13 D9: the sync-gate dialog's "Review now" and the import summary dialog's
  // "Review placements" both jump to an unfiltered Insights feed.
  const openInsights = () => {
    setInsightsFilterId(null);
    setRoute("insights");
  };

  const openFromNote = (id: string) => {
    setOpenNoteId(id);
    setRoute("notes");
  };
  const openFromDrawing = (id: string) => {
    setOpenDrawingId(id);
    setRoute("drawing");
  };

  const submitSearch = (query: string) => {
    setSearchOpen(false);
    setSearchQuery(query);
    setRoute("search");
  };

  // Popup click: note/drawing open directly; anything else jumps to the Search
  // screen keyed on its own title (near-certain top hit there, with Inspector).
  const openFromPopup = (o: TesseractObject) => {
    setSearchOpen(false);
    if (o.type === "note") openFromNote(o.id);
    else if (o.type === "canvas_drawing") openFromDrawing(o.id);
    else submitSearch(o.title ?? o.aiTitle ?? "");
  };

  // --- v0.16: keyboard shortcuts -------------------------------------------

  // Overrides live in config.json; everything else falls back to the shipped
  // defaults, so this recomputes only when the user actually rebinds something.
  const keymap = useMemo(() => resolveKeymap(settings.data?.shortcuts), [settings.data?.shortcuts]);

  // Fallback create paths, used when the Board isn't the live screen (it has a
  // better one — viewport-centred, auto-filing into a box under the spawn point).
  const createNoteAnywhere = async () => {
    const o = await api.createObject({
      type: "note",
      title: null,
      content: JSON.stringify(EMPTY_DOC),
      source: "note_editor",
      canvasId: inboxId,
      canvasX: 100 + Math.random() * 120,
      canvasY: 100 + Math.random() * 120,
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
    const o = await api.createObject({
      type: "canvas_drawing",
      title: "Drawing",
      content: "[]",
      source: "inbox",
      canvasId: inboxId,
      canvasX: 100 + Math.random() * 120,
      canvasY: 100 + Math.random() * 120,
    });
    invalidateObjectViews(qc);
    openFromDrawing(o.id);
  };

  const handlers: ShortcutHandlers = {
    "nav.board": () => setRoute("board"),
    "nav.notes": () => setRoute("notes"),
    "nav.folders": () => setRoute("folders"),
    "nav.timeline": () => setRoute("timeline"),
    "nav.insights": () => {
      setInsightsFilterId(null); // same rule as the rail click — full feed, not a stale filter
      setRoute("insights");
    },
    "nav.trash": () => setRoute("trash"),
    "nav.settings": () => setRoute("settings"),
    "search.open": () => setSearchOpen(true),
    "help.shortcuts": () => setHelpOpen((v) => !v),
    // The Board has a better create path when it's live (viewport-centred spawn +
    // v0.15.3 auto-filing). Branch on the registration explicitly rather than on
    // the call's return value — a `void`-returning action would otherwise fall
    // through and create a second Object.
    "create.note": () => {
      const board = boardActions();
      return board ? board.newNote() : createNoteAnywhere();
    },
    "create.drawing": () => {
      const board = boardActions();
      return board ? board.newDrawing() : createDrawingAnywhere();
    },
    // Board-only: there's no viewport to spawn into anywhere else. Says so rather
    // than no-op'ing silently — KNOWN_ISSUES § v0.16 flagged the silence as the
    // thing most likely to read as broken.
    "create.box": () => {
      const board = boardActions();
      if (board) board.newBox();
      else toast("New box works on the Inbox board");
    },
    "create.bookmark": () => {
      const board = boardActions();
      if (board) board.newBookmark();
      else toast("New bookmark works on the Inbox board");
    },
    "edit.undo": async () => {
      const label = await popUndo(route);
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
        result = board ? await board.pasteAt(data) : await pasteToInbox(data, defaultSpot(inboxId));
      } catch (err) {
        toast.error(`Paste failed: ${err}`);
        return;
      }
      if (!result) return; // nothing usable on the clipboard — leave the native paste alone
      e.preventDefault();
      invalidateObjectViews(qc);
      pushUndo({
        route,
        label: `Paste ${result.label}`,
        objectId: result.id,
        undo: async () => {
          await api.deleteObject(result.id);
          invalidateObjectViews(qc);
        },
      });
      // The Board shows the new card immediately; everywhere else needs a way in.
      if (board) toast(`Pasted ${result.label}`);
      else
        toast(`Pasted ${result.label} to Inbox`, {
          action: { label: "View", onClick: () => setRoute("board") },
        });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxId, route]);

  if (vault.isLoading) return <p style={{ padding: 16 }}>Loading…</p>;
  if (!vault.data) return <FirstRun />;

  // The drawing editor is a full-screen surface (no rail).
  if (route === "drawing" && openDrawingId)
    return (
      <DrawingEditor
        drawingId={openDrawingId}
        onBack={() => setRoute("board")}
      />
    );

  return (
    // overflow:hidden — the app shell is a fixed 100vh viewport (screens own their
    // internal scroll). It also masks the Inspector's slide-in-from-right: without it
    // the panel's brief 16px overshoot past the right edge spawned a transient
    // horizontal scrollbar, whose appear/disappear shifted the whole layout (the
    // "bounce"). Clipped here, the panel just emerges cleanly from the edge.
    <div style={{ display: "flex", height: "100vh", overflow: "hidden" }}>
      <nav className="rail">
        <button
          className={route === "board" ? "active" : ""}
          onClick={() => setRoute("board")}
          title="Inbox (bulletin board)"
        >
          <Inbox size={20} strokeWidth={1.75} />
          <span>Inbox</span>
        </button>
        <button
          className={route === "notes" ? "active" : ""}
          onClick={() => setRoute("notes")}
          title="Notes"
        >
          <NotebookPen size={20} strokeWidth={1.75} />
          <span>Notes</span>
        </button>
        <button
          className={route === "folders" ? "active" : ""}
          onClick={() => setRoute("folders")}
          title="Folders & Tags"
        >
          <Folder size={20} strokeWidth={1.75} />
          <span>Folders</span>
        </button>
        <button
          className={route === "timeline" ? "active" : ""}
          onClick={() => setRoute("timeline")}
          title="Timeline"
        >
          <History size={20} strokeWidth={1.75} />
          <span>Timeline</span>
        </button>
        <button onClick={() => setSearchOpen(true)} title={`Search (${keymap["search.open"]})`}>
          <SearchIcon size={20} strokeWidth={1.75} />
          <span>Search</span>
        </button>
        <button
          className={route === "insights" ? "active" : ""}
          onClick={() => {
            setInsightsFilterId(null); // nav click ⇒ full feed, not a stale filter
            setRoute("insights");
          }}
          title="Insights"
          style={{ position: "relative" }}
        >
          <Lightbulb size={20} strokeWidth={1.75} />
          <span>Insights</span>
          {/* D9: pending-count badge, no toasts/popups */}
          {!!pendingInsights.data && (
            <span
              style={{
                position: "absolute",
                top: 2,
                right: 8,
                background: "var(--primary)",
                color: "var(--primary-foreground)",
                borderRadius: 999,
                fontSize: 10,
                lineHeight: "14px",
                minWidth: 14,
                height: 14,
                padding: "0 3px",
                textAlign: "center",
              }}
            >
              {pendingInsights.data}
            </span>
          )}
        </button>
        <button
          className={route === "settings" ? "active" : ""}
          onClick={() => setRoute("settings")}
          title="Settings"
        >
          <SettingsIcon size={20} strokeWidth={1.75} />
          <span>Settings</span>
        </button>
        {/* v0.8.5 §5.2: small, bottom of the rail. */}
        <button
          className={route === "trash" ? "active" : ""}
          onClick={() => setRoute("trash")}
          title="Trash"
          style={{ marginTop: "auto", opacity: 0.75 }}
        >
          <Trash2 size={18} strokeWidth={1.75} />
          <span>Trash</span>
        </button>
      </nav>
      <div style={{ flex: 1, minWidth: 0 }}>
        {route === "board" ? (
          <Board
            onOpenNote={openFromNote}
            onOpenDrawing={openFromDrawing}
            onOpenInsights={openInsightsFor}
            onNavigateToInsights={openInsights}
          />
        ) : route === "settings" ? (
          <Settings onNavigateToInsights={openInsights} />
        ) : route === "insights" ? (
          <Insights filterObjectId={insightsFilterId} />
        ) : route === "trash" ? (
          <Trash />
        ) : route === "folders" ? (
          <Folders onOpenNote={openFromNote} onOpenDrawing={openFromDrawing} />
        ) : route === "timeline" ? (
          <Timeline onOpenNote={openFromNote} onOpenDrawing={openFromDrawing} />
        ) : route === "search" ? (
          <Search key={searchQuery} initialQuery={searchQuery} onOpenNote={openFromNote} onOpenDrawing={openFromDrawing} />
        ) : (
          <Notes openNoteId={openNoteId} onOpenInsights={openInsightsFor} />
        )}
      </div>

      {searchOpen && (
        <SearchPopup onClose={() => setSearchOpen(false)} onOpenObject={openFromPopup} onSubmit={submitSearch} />
      )}
      <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} keymap={keymap} />
      <Toaster position="bottom-center" />
    </div>
  );
}
