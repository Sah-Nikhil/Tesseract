import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, ChevronDown, FileText, History, PanelRight, Pin, PinOff, Plus, Trash2, Search as SearchIcon } from "lucide-react";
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
import type { ContentFormat, ObjectVersionResponse, TesseractObject } from "@tesseract/shared";
import {
  useCreateObject,
  useDeleteObject,
  useInbox,
  useObjects,
  useSettings,
  useUpdateObject,
} from "../lib/queries";
import { mainViewOf } from "../lib/mainView";
import { checkpointNoteVersion, isNoteChangedElsewhere } from "../lib/api";
import { isRestoreStillRunning, restoreNoteVersionAnywhere } from "../lib/noteRestore";
import { registerRestoreHost } from "../lib/noteEditors";
import { versionTime, waitForMutationsIdle } from "../lib/noteHistory";
import { heldNotesVersion, isNoteHeld, restoreBusyNoteId, subscribeRestoreBusy } from "../lib/restoreBusy";
import type { NoteEditorControl } from "../lib/noteSave";
import { EMPTY_DOC, summarize } from "../lib/tiptap";
import { defaultSpot } from "../lib/inbox-paste";
import { confirmAction } from "../lib/confirm";
import { formatCombo, shortcutDef } from "../lib/shortcuts";
import NoteEditor from "../components/NoteEditor";
import { AnimatedInspector } from "../components/Inspector";
import { NoteHistoryPanel, NoteVersionPreview } from "../components/NoteHistoryPanel";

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
          gap: "0.375rem",
          fontSize: "var(--text-base)",
          lineHeight: "var(--text-base--line-height)",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{title || "New note"}</span>
        {note.listPinned && <Pin size={14} style={{ flexShrink: 0, marginLeft: "auto", color: "var(--accent-text)" }} />}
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
          fontSize: "var(--text-sm)",
          lineHeight: "var(--text-sm--line-height)",
          marginTop: "0.125rem",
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
  // v0.35 final review (F1): every selection goes through `selectNote`, which refuses while
  // a restore runs — checked when the selection is committed, so a callback that started
  // before the restore (a New note being created) can't swap the editor out from under it.
  const selectNote = useCallback((id: string | null) => {
    if (restoreBusyNoteId() !== null) return;
    setSelectedId(id);
  }, []);
  // What is on screen *now*, for a restore that resumes after its confirm dialog.
  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  const [query, setQuery] = useState("");
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  // v0.35 (ADR-0055): the history panel, the version shown in the editor's place, and
  // what a restore needs: the editor taken off screen, then remounted under a new key.
  const qc = useQueryClient();
  const [historyOpen, setHistoryOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(rootRef, THREE_COLUMNS_MIN);
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  // Fix round 7: any restore (this screen's History, or the hide toast from anywhere) draws
  // the modal busy layer below while it runs (`lib/noteRestore.ts` owns the busy state).
  const restoring = useSyncExternalStore(subscribeRestoreBusy, () => restoreBusyNoteId() !== null);
  // Fix round 8 (review r7, P2-1): a note held closed after a restore gave up waiting (a save
  // or the restore command still running) shows a placeholder until that write settles.
  useSyncExternalStore(subscribeRestoreBusy, heldNotesVersion);
  // v0.35 re-check (R2): which Note's editor a restore has taken off screen, and a
  // remount counter per Note — so a restore of A can never unmount or remount B's.
  const [editorOffFor, setEditorOffFor] = useState<string | null>(null);
  const [editorEpochs, setEditorEpochs] = useState<Record<string, number>>({});
  const editorControl = useRef<NoteEditorControl | null>(null);
  // While a restore runs, nothing may change the Note on screen (`lib/restoreBusy.ts`).
  const busy = () => restoreBusyNoteId() !== null;

  // v0.35: leaving a Note (another one opened, or this screen closed) keeps its latest
  // text as a version if it changed, after the editor's unmount save has landed.
  // NoteEditor flushes in its own cleanup, in the same commit as this cleanup, so
  // `waitForMutationsIdle` (a macrotask, then no mutation in flight) is what orders the
  // checkpoint after that save.
  useEffect(() => {
    setPreviewVersionId(null);
    if (!selectedId) return;
    const id = selectedId;
    return () => {
      void waitForMutationsIdle(qc)
        .then(() => checkpointNoteVersion(id))
        .then((recorded) => {
          if (recorded) void qc.invalidateQueries({ queryKey: ["noteVersions", id] });
        })
        .catch((e) => console.warn("[tesseract] note checkpoint failed", e));
    };
  }, [selectedId, qc]);

  // Wikilink click (§5.2 D1): a note navigates the editor; any other type opens
  // the Inspector on it without leaving the current note.
  // v0.36 re-check 2 (R7): the note the phone changed, even after a switch. Stable, so the
  // editor's phone-edit effect doesn't re-run on every render of this screen (fix round 5).
  const showHistoryFor = useCallback(
    (id: string) => {
      if (id !== selectedIdRef.current) selectNote(id);
      setHistoryOpen(true);
    },
    [selectNote],
  );

  const navigateFromWikilink = useCallback((object: TesseractObject) => {
    if (restoreBusyNoteId() !== null) return;
    if (object.type === "note") selectNote(object.id);
    setInspectorId(object.id);
    setInspectorOpen(true);
  }, [selectNote]);

  // Inspector relationship-row click: same rule, driven by the peer summary alone.
  const navigateFromInspector = useCallback((peer: { id: string; type: string }) => {
    if (restoreBusyNoteId() !== null) return;
    if (peer.type === "note") selectNote(peer.id);
    setInspectorId(peer.id);
  }, [selectNote]);

  // When navigated here from a Canvas card, select that note (v0.3).
  useEffect(() => {
    if (openNoteId) selectNote(openNoteId);
  }, [openNoteId, selectNote]);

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
    if (busy()) return;
    const inboxId = inbox.data?.id ?? null;
    const spot = inboxId ? await defaultSpot(inboxId) : null;
    if (busy()) return; // a restore began while the spot was looked up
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
      // Refused if a restore began meanwhile: the new note is in the list, not on screen.
      { onSuccess: (o) => selectNote(o.id) },
    );
  };

  // v0.42.1: with the Graph as main, Ctrl+N opens the create bar instead.
  const graphIsMain = mainViewOf(useSettings().data) === "graph";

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
    if (busy()) return;
    // v0.8.5: recoverable for 15 days (ADR-0014) — no more "can't be undone" tone.
    const title = summarize(n.content, n.contentFormat).title || "New note";
    if (!(await confirmAction({ title: `Move “${title}” to Trash?`, okLabel: "Move to Trash" }))) return;
    deleteObject.mutate(n.id);
    if (selectedId === n.id) selectNote(null);
  };

  // v0.35 (ADR-0055): restore through `runRestore`, whose order is the guard against the
  // editor's own save overwriting the restore (see its comment). v0.35 re-check (R2):
  // everything is bound to the Note and the editor instance on screen when the user
  // confirmed, and nothing can change them until the editor is back — the sidebar, New,
  // wikilinks, the Inspector, the route stack and every shortcut are blocked by
  // `restoreBusy` and the modal busy layer below.
  const restoreVersion = async (version: ObjectVersionResponse) => {
    if (!selected || restoring || busy()) return;
    const ok = await confirmAction({
      title: `Restore the version from ${versionTime(version.createdAt, Date.now())}?`,
      description: "The note's current text stays in its history, marked Before restore.",
      okLabel: "Restore",
    });
    if (!ok || busy()) return;
    // Bound to the Note the version belongs to, checked against what is on screen now —
    // not the pre-dialog closure: a New note finishing during the dialog may have
    // replaced it (F1). The handle must be that Note's editor too.
    const id = version.objectId;
    if (selectedIdRef.current !== id || !editorControl.current || editorControl.current.noteId !== id) {
      toast.error("Couldn't restore this version: another note is open now. Nothing changed.");
      return;
    }
    try {
      await restoreNoteVersionAnywhere(qc, id, version.id);
      setPreviewVersionId(null);
      toast.success("Version restored");
    } catch (e) {
      // Fix round 8: issued but not answered yet — not a failure.
      if (isRestoreStillRunning(e)) {
        setPreviewVersionId(null);
        toast.warning(`Restoring this version: ${e.message}.`);
        void e.late.then(
          () => toast.success("Version restored"),
          (err: unknown) => toast.error(`Couldn't restore this version: ${String(err)}. Your text is unchanged.`),
        );
        return;
      }
      // v0.36 re-check (N7): the base check's code in plain words.
      const why = isNoteChangedElsewhere(e)
        ? "the phone changed this note. Choose on the strip first, then restore again"
        : e instanceof Error
          ? e.message
          : String(e);
      toast.error(`Couldn't restore this version: ${why}. Your text is unchanged.`);
    }
  };

  // Fix round 7 (review r6, P1-1): this screen renders a note's editor, so the restore
  // engine (`lib/noteRestore.ts`) asks it to take that editor off screen — synchronously, so
  // its unmount save is already sent — and to put a fresh one back, under a new key, reading
  // the seeded caches.
  useEffect(
    () =>
      registerRestoreHost({
        unmount: (id) => {
          if (selectedIdRef.current === id) flushSync(() => setEditorOffFor(id));
        },
        remount: (id) => {
          setEditorEpochs((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 }));
          setEditorOffFor((cur) => (cur === id ? null : cur));
        },
      }),
    [],
  );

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
        <div className="section-label" style={{ padding: "1rem 0.625rem 0.375rem" }}>
          {label}
        </div>
        <div className="flex flex-col gap-0.5">
        {rows.map((n) => (
          <NoteRow
            key={n.id}
            note={n}
            selected={n.id === selectedId}
            onSelect={() => {
              if (busy()) return;
              selectNote(n.id);
              setInspectorId(n.id);
            }}
            onPin={() => togglePin(n)}
            onDelete={() => void remove(n)}
          />
        ))}
        </div>
      </div>
    );

  return (
    <div ref={rootRef} style={{ display: "flex", height: "100vh" }}>
      {/* Sidebar. Hidden, not unmounted, while a side panel needs its room (v0.40), so the
          search and the scroll position are there when the panel closes. */}
      <aside
        className={narrow && (inspectorOpen || (historyOpen && selected)) ? "hidden" : "flex"}
        style={{
          width: 288,
          flexShrink: 0,
          borderRight: "1px solid var(--border)",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: "0.5rem", display: "flex", gap: "0.5rem" }}>
          <div className="relative min-w-0 flex-1">
            <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notes…"
              className="pl-8.5"
            />
          </div>
          <div style={{ display: "flex" }}>
            <Button
              variant="outline"
              className="rounded-r-none border-r-0 px-2.5"
              onClick={() => newNote()}
              title={graphIsMain ? "New note" : `New note (${formatCombo(shortcutDef("create.note")!.defaultCombo)})`}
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
        <div style={{ overflowX: "hidden", overflowY: "auto", flex: 1, padding: "0 0.375rem 0.5rem" }}>
          {filtered.length === 0 && (
            <p style={{ padding: "0.625rem", color: "var(--muted-foreground)" }}>No notes.</p>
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
                display: "grid",
                // Back in the corner, and the dates over the text, or beside Back without the room.
                gridTemplateColumns: "minmax(max-content, calc((100% - 660px) / 2)) 1fr auto",
                alignItems: "center",
                height: "3rem",
                flexShrink: 0,
                borderBottom: "1px solid var(--border)",
                fontSize: "var(--text-sm)",
                color: "var(--muted-foreground)",
              }}
            >
              <span style={{ padding: backButton ? "0 0.625rem 0 0.75rem" : "0 0 0 1.5rem" }}>{backButton}</span>
              <span style={{ minWidth: 0 }}>
                Created {fmtDate(selected.createdAt)} · Modified{" "}
                {fmtDate(selected.modifiedAt)}
              </span>
              <span style={{ display: "flex", gap: "0.25rem", paddingRight: "0.75rem" }}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={historyOpen ? "Hide version history" : "Version history"}
                  aria-pressed={historyOpen}
                  style={historyOpen ? { color: "var(--accent-text)", background: "var(--accent-subtle)" } : { color: "var(--muted-foreground)" }}
                  onClick={() => {
                    if (historyOpen) setPreviewVersionId(null);
                    setHistoryOpen((o) => !o);
                  }}
                >
                  <History />
                </Button>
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
            <div style={{ flex: 1, overflowX: "hidden", overflowY: "auto", padding: "0.75rem 1.5rem 3rem" }}>
              <div style={{ maxWidth: 660, margin: "0 auto" }}>
                {previewVersionId && (
                  <NoteVersionPreview
                    noteId={selected.id}
                    versionId={previewVersionId}
                    restoring={restoring}
                    onRestore={(v) => void restoreVersion(v)}
                    onBack={() => setPreviewVersionId(null)}
                  />
                )}
                {/* Hidden, not unmounted, while a version is previewed: unmounting would
                    save and remount it for nothing. Only a restore takes it off screen
                    (`editorOff`), and the remount gets a new key so it starts from the
                    restored text. */}
                {isNoteHeld(selected.id) && !previewVersionId && (
                  <div className="text-base text-muted-foreground">
                    Still saving this note. It opens again as soon as that finishes.
                  </div>
                )}
                {editorOffFor !== selected.id && !isNoteHeld(selected.id) && (
                  <div style={previewVersionId ? { display: "none" } : undefined}>
                    <NoteEditor
                      key={`${selected.id}:${editorEpochs[selected.id] ?? 0}`}
                      note={selected}
                      onNavigateToObject={navigateFromWikilink}
                      controlRef={editorControl}
                      onShowHistory={showHistoryFor}
                    />
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            {backButton && <div style={{ padding: "0.5rem 0.75rem" }}>{backButton}</div>}
            <div style={{ margin: "auto", color: "var(--muted-foreground)" }}>
              Select or create a note.
            </div>
          </>
        )}
      </main>

      {historyOpen && selected && (
        <NoteHistoryPanel
          noteId={selected.id}
          selectedVersionId={previewVersionId}
          onSelect={(v) => {
            if (!busy()) setPreviewVersionId(v);
          }}
          onClose={() => {
            setHistoryOpen(false);
            setPreviewVersionId(null);
          }}
        />
      )}

      {/* v0.35 re-check (R2): modal while a restore saves and swaps the editor. Blocks
          every click (the rail included), and as a `role="dialog"` with
          `data-state="open"` it silences every global shortcut too. */}
      {restoring && (
        <div
          role="dialog"
          aria-modal="true"
          data-state="open"
          aria-label="Restoring a version"
          className="fixed inset-0 z-50 grid place-items-center bg-background/40"
        >
          <div className="rounded-lg border bg-card px-4 py-2.5 text-base shadow-sm">Restoring version…</div>
        </div>
      )}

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
