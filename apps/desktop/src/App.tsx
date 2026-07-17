import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import type { TesseractObject } from "@tesseract/shared";
import { useVaultStatus, usePendingInsightsCount } from "./lib/queries";
import { getSettings } from "./lib/api";
import { applyThemePref, getThemePref } from "./lib/theme";
import { checkForUpdatesOnLaunch } from "./lib/updater";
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
import { Toaster } from "@/components/ui/sonner";
import "./rail.css";

type Route = "board" | "notes" | "drawing" | "folders" | "insights" | "settings" | "trash" | "search" | "timeline";

export default function App() {
  const vault = useVaultStatus();
  const [route, setRoute] = useState<Route>("board");
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [openDrawingId, setOpenDrawingId] = useState<string | null>(null);
  const [insightsFilterId, setInsightsFilterId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const pendingInsights = usePendingInsightsCount();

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

  // D11: global Ctrl+K / Cmd+K opens the Spotlight-style popup from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
        <button onClick={() => setSearchOpen(true)} title="Search (Ctrl+K)">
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
      <Toaster position="bottom-center" />
    </div>
  );
}
