import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, FileText, PanelRight, Pin, PinOff, Plus, Trash2, Search as SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "../components/ui/input";
import { cn } from "../lib/utils";
import { shortDate } from "../lib/shortDate";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ContentFormat, TesseractObject } from "@tesseract/shared";
import {
  useCreateObject,
  useDeleteObject,
  useInbox,
  useObjects,
  useUpdateObject,
} from "../lib/queries";
import { EMPTY_DOC, summarize } from "../lib/tiptap";
import { defaultSpot } from "../lib/inbox-paste";
import { confirmAction } from "../lib/confirm";
import NoteEditor from "../components/NoteEditor";
import { AnimatedInspector } from "../components/Inspector";

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function NoteRow({
  note,
  selected,
  onSelect,
  onPin,
  onDelete,
}: {
  note: TesseractObject;
  selected: boolean;
  onSelect: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  const { title, snippet } = summarize(note.content, note.contentFormat);
  return (
    // v0.20: the row's two hover buttons, also on right-click. This list had no
    // context menu at all, so once the WebView's own menu was suppressed
    // (`lib/native-menu.ts`) right-clicking a note did nothing whatsoever.
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          onClick={onSelect}
          className={cn(
            "group/row relative cursor-pointer rounded-lg px-2.5 py-2 transition-colors duration-100",
            selected ? "bg-accent-subtle" : "hover:bg-accent",
          )}
        >
      <div
        // Dark: a step heavier and full foreground, against a dimmer snippet below. With
        // light text on a dark ground the two lines sat 0.2 L apart at weights 470 and 380,
        // and the title stopped reading as the row's name. Light keeps its values.
        className="font-medium text-foreground group-focus-within/row:pr-14 group-hover/row:pr-14 dark:font-semibold"
        style={{
          // minWidth:0 — a flex child's default `min-width:auto` refuses to shrink
          // below its content, so the ellipsis never engaged and a long title
          // widened the whole list instead.
          minWidth: 0,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          display: "flex",
          alignItems: "center",
          gap: 5,
          fontSize: 13.5,
          lineHeight: "19px",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{title || "New note"}</span>
        {note.listPinned && <Pin size={12} style={{ flexShrink: 0, marginLeft: "auto", color: "var(--accent-text)" }} />}
      </div>
        {/* Hover-revealed, as the comment above always said: the `row-actions` class
            this carried had no rule behind it anywhere, so every row drew both icons
            permanently. Same pattern as the Inspector's `revealOnRowHover` — keyboard
            focus still shows them, and so does the selected row. */}
        <span
          // Floats over the end of the title rather than reserving a column of its own:
          // two invisible buttons used to cost every row 52px of title.
          className="absolute top-1.5 right-1.5 flex gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100"
        >
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground"
            title={note.listPinned ? "Unpin from top" : "Pin to top"}
            onClick={(e) => {
              e.stopPropagation();
              onPin();
            }}
          >
            {note.listPinned ? <PinOff /> : <Pin />}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-destructive"
            title="Move to Trash"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 />
          </Button>
        </span>
      {/* overflowWrap:anywhere — a snippet is raw note text, so it routinely holds an
          unbreakable token (a pasted URL, a `[[wikilink]]`). Without this the line
          can't wrap, sets the row's intrinsic width, and the sidebar grows a
          horizontal scrollbar. Clamped to two lines so one link doesn't eat the row. */}
      <div
        // Dark only: muted-foreground pulled 10% toward the ground. 4.5:1 still holds on the
        // selected row's `accent-subtle`, the darkest-contrast ground this line sits on.
        className="text-muted-foreground dark:text-[color:color-mix(in_oklch,var(--muted-foreground)_90%,var(--background))]"
        style={{
          fontSize: 12.5,
          lineHeight: "18px",
          marginTop: 1,
          overflowWrap: "anywhere",
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: 2,
          overflow: "hidden",
        }}
      >
        {shortDate(note.modifiedAt)}
        {snippet ? ` · ${snippet}` : ""}
      </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onPin}>
          {note.listPinned ? <PinOff size={14} /> : <Pin size={14} />}
          {note.listPinned ? "Unpin from top" : "Pin to top"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 size={14} /> Move to Trash
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export default function Notes({
  openNoteId,
  onOpenInsights,
  onBack,
}: {
  openNoteId?: string | null;
  onOpenInsights?: (id: string) => void;
  /** v0.31.16: set when this screen was opened from somewhere (a canvas, Folders,
   *  Search…) rather than from the rail, so Back returns there. */
  onBack?: () => void;
}) {
  const notes = useObjects("note");
  const inbox = useInbox();
  const createObject = useCreateObject();
  const deleteObject = useDeleteObject();
  const updateObject = useUpdateObject();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  // Wikilink click (§5.2 D1): a note navigates the editor; any other type opens
  // the Inspector on it without leaving the current note.
  const navigateFromWikilink = useCallback((object: TesseractObject) => {
    if (object.type === "note") setSelectedId(object.id);
    setInspectorId(object.id);
    setInspectorOpen(true);
  }, []);

  // Inspector relationship-row click: same rule, driven by the peer summary alone.
  const navigateFromInspector = useCallback((peer: { id: string; type: string }) => {
    if (peer.type === "note") setSelectedId(peer.id);
    setInspectorId(peer.id);
  }, []);

  // When navigated here from a Canvas card, select that note (v0.3).
  useEffect(() => {
    if (openNoteId) setSelectedId(openNoteId);
  }, [openNoteId]);

  // v0.13 D-user-3: format chosen at creation — plain "New note" (unchanged
  // default, Ctrl+N) stays a tiptap-format note with no contentFormat field
  // (server defaults it to 'tiptap'); "New Markdown note" starts as an empty
  // markdown string. Every capture lands on the Inbox (CONTEXT.md) — place the
  // card immediately rather than waiting for the next launch's backfill.
  //
  // v0.18.3: the placement used to be `100 + Math.random()*120` on both axes —
  // a 120px box for 240x160 cards, so every note made from this screen buried the
  // last one. `defaultSpot` reads the Inbox and spirals to a free slot instead.
  const newNote = async (format: ContentFormat = "tiptap") => {
    const inboxId = inbox.data?.id ?? null;
    const spot = inboxId ? await defaultSpot(inboxId) : null;
    createObject.mutate(
      {
        type: "note",
        title: null,
        content: format === "markdown" ? "" : JSON.stringify(EMPTY_DOC),
        source: "note_editor",
        canvasId: inboxId,
        canvasX: spot?.x ?? 100,
        canvasY: spot?.y ?? 100,
        ...(format === "markdown" ? { contentFormat: format } : {}),
      },
      { onSuccess: (o) => setSelectedId(o.id) },
    );
  };

  // v0.16: Ctrl+N used to be a screen-local listener here. It's now the rebindable
  // `create.note` action, dispatched globally from App.tsx — a shortcut this screen
  // owned privately could never have honoured a rebind made in Settings.

  // useMemo for a stable reference while loading — see Board.tsx's identical
  // comment; this feeds the `filtered` useMemo below and was re-running every
  // render otherwise.
  const all = useMemo(() => notes.data ?? [], [notes.data]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((n) => {
      const { title, snippet } = summarize(n.content, n.contentFormat);
      return (title + " " + snippet).toLowerCase().includes(q);
    });
  }, [all, query]);

  const pinned = filtered.filter((n) => n.listPinned);
  const rest = filtered.filter((n) => !n.listPinned);

  const selected = all.find((n) => n.id === selectedId) ?? null;

  const remove = async (n: TesseractObject) => {
    // v0.8.5: recoverable for 15 days (ADR-0014) — no more "can't be undone" tone.
    const title = summarize(n.content, n.contentFormat).title || "New note";
    if (!(await confirmAction({ title: `Move “${title}” to Trash?`, okLabel: "Move to Trash" }))) return;
    deleteObject.mutate(n.id);
    if (selectedId === n.id) setSelectedId(null);
  };

  const togglePin = (n: TesseractObject) =>
    updateObject.mutate({ id: n.id, patch: { listPinned: !n.listPinned } });

  const backButton = onBack && (
    <Button variant="outline" size="sm" onClick={onBack} title="Back">
      <ArrowLeft /> Back
    </Button>
  );

  const section = (label: string, rows: TesseractObject[]) =>
    rows.length > 0 && (
      <div>
        <div className="section-label" style={{ padding: "12px 10px 4px" }}>
          {label}
        </div>
        {rows.map((n) => (
          <NoteRow
            key={n.id}
            note={n}
            selected={n.id === selectedId}
            onSelect={() => {
              setSelectedId(n.id);
              setInspectorId(n.id);
            }}
            onPin={() => togglePin(n)}
            onDelete={() => void remove(n)}
          />
        ))}
      </div>
    );

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      {/* Sidebar */}
      <aside
        style={{
          width: 288,
          flexShrink: 0,
          borderRight: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: "8px 8px 4px", display: "flex", gap: 6 }}>
          <div className="relative min-w-0 flex-1">
            <SearchIcon size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notes…"
              className="pl-7 text-[13px]"
            />
          </div>
          <div style={{ display: "flex" }}>
            <Button
              variant="outline"
              className="rounded-r-none border-r-0 px-2.5"
              onClick={() => newNote()}
              title="New note (Ctrl+N)"
            >
              <Plus /> New
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="w-7 rounded-l-none px-0" title="New note options">
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => newNote()}>
                  <Plus /> New note
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => newNote("markdown")}>
                  <FileText /> New Markdown note
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {/* overflowX:hidden for the same reason as the editor pane below — `overflowY:auto`
            promotes the other axis to `auto`, so any row that overflows by a pixel gives
            the list a horizontal scrollbar. Rows are ellipsised/wrapped, never scrolled. */}
        <div style={{ overflowX: "hidden", overflowY: "auto", flex: 1, padding: "0 6px 8px" }}>
          {filtered.length === 0 && (
            <p style={{ padding: 10, color: "var(--muted-foreground)" }}>No notes.</p>
          )}
          {section("Pinned", pinned)}
          {section(pinned.length ? "Notes" : "", rest)}
        </div>
      </aside>

      {/* Editor pane */}
      <main style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {selected ? (
          <>
            <header
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                height: 44,
                flexShrink: 0,
                padding: "0 12px 0 max(24px, calc((100% - 660px) / 2))",
                borderBottom: "1px solid var(--border)",
                fontSize: 12,
                color: "var(--muted-foreground)",
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {backButton}
                <span>
                  Created {fmtDate(selected.createdAt)} · Modified{" "}
                  {fmtDate(selected.modifiedAt)}
                </span>
              </span>
              <span style={{ display: "flex", gap: 2 }}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={inspectorOpen ? "Hide Inspector" : "Show Inspector"}
                  aria-pressed={inspectorOpen}
                  style={inspectorOpen ? { color: "var(--accent-text)", background: "var(--accent-subtle)" } : { color: "var(--muted-foreground)" }}
                  onClick={() => {
                    setInspectorId((id) => id ?? selected.id);
                    setInspectorOpen((o) => !o);
                  }}
                >
                  <PanelRight />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-destructive"
                  title="Move to Trash"
                  onClick={() => void remove(selected)}
                >
                  <Trash2 />
                </Button>
              </span>
            </header>
            {/* overflow-x hidden (not the default that `overflowY:auto` promotes to
                `auto`): a wide note otherwise gave the pane horizontal scroll, and the
                vertically-sticky toolbar drifted left + clipped its first button when
                scrolled right. Wide code/tables scroll inside their own boxes. */}
            <div style={{ flex: 1, overflowX: "hidden", overflowY: "auto", padding: "10px 24px 24px" }}>
              <div style={{ maxWidth: 660, margin: "0 auto" }}>
                <NoteEditor
                  key={selected.id}
                  note={selected}
                  onNavigateToObject={navigateFromWikilink}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            {backButton && <div style={{ padding: "8px 16px" }}>{backButton}</div>}
            <div style={{ margin: "auto", color: "var(--muted-foreground)" }}>
              Select or create a note.
            </div>
          </>
        )}
      </main>

      <AnimatedInspector
        open={inspectorOpen && inspectorId !== null}
        objectId={inspectorId}
        onClose={() => setInspectorOpen(false)}
        onNavigate={navigateFromInspector}
        onOpenInsights={onOpenInsights}
      />

    </div>
  );
}
