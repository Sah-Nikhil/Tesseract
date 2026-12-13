// v0.35 (ADR-0055): a Note's version history on the Notes screen.
//
// `NoteHistoryPanel` is the right-hand list (newest first: time, source badge, title);
// `NoteVersionPreview` is the read-only render that takes the editor's place while a
// version is selected, with "Restore this version". The restore itself is driven by
// `Notes.tsx` (`runRestore`), because it has to unmount the editor first.

import { useMemo } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import { History, Laptop, RotateCcw, Smartphone, Undo2, X } from "lucide-react";
import type { ObjectVersionResponse, ObjectVersionSummary } from "@tesseract/shared";
import { Button } from "@/components/ui/button";
import { cn } from "../lib/utils";
import { useAttachments, useNoteVersion, useNoteVersions } from "../lib/queries";
import { versionDoc, versionLabel, versionSize, versionTime } from "../lib/noteHistory";
import { Wikilink } from "../editor/wikilink";
import "../editor.css";

/** Same attribute `NoteEditor` stores on an inline image, so a version's images parse. */
const VersionImage = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), "data-attachment-id": { default: null } };
  },
});

function SourceBadge({ source, isDraft }: { source: ObjectVersionSummary["source"]; isDraft?: boolean }) {
  const Icon = source === "phone" ? Smartphone : source === "restore" ? Undo2 : Laptop;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-[11px] leading-[16px]",
        source === "restore"
          ? "border-transparent bg-accent-subtle text-accent-text"
          : "border-border text-muted-foreground",
      )}
    >
      <Icon className="size-3" aria-hidden />
      {versionLabel({ source, isDraft })}
    </span>
  );
}

export function NoteHistoryPanel({
  noteId,
  selectedVersionId,
  onSelect,
  onClose,
  now = Date.now(),
}: {
  noteId: string;
  selectedVersionId: string | null;
  onSelect: (versionId: string | null) => void;
  onClose: () => void;
  now?: number;
}) {
  const versions = useNoteVersions(noteId);
  const list = versions.data ?? [];

  return (
    <aside
      aria-label="Version history"
      className="flex h-screen w-80 shrink-0 flex-col overflow-hidden border-l bg-background"
    >
      <header className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
        <span className="flex items-center gap-2 text-[13px] font-medium">
          <History className="size-4 text-muted-foreground" aria-hidden />
          Version history
          {list.length > 0 && <span className="font-normal text-muted-foreground">{list.length}</span>}
        </span>
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" title="Close history" onClick={onClose}>
          <X />
        </Button>
      </header>

      <div className="flex-1 overflow-x-hidden overflow-y-auto p-1.5">
        {versions.isLoading && <p className="p-3 text-[12.5px] text-muted-foreground">Loading…</p>}
        {versions.isError && (
          <p className="p-3 text-[12.5px] text-destructive">Couldn't load this note's history: {String(versions.error)}</p>
        )}
        {versions.isSuccess && list.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <History className="size-6 text-muted-foreground" aria-hidden />
            <p className="m-0 text-[13px] font-medium">No earlier versions yet</p>
            <p className="m-0 text-[12.5px] leading-[1.5] text-muted-foreground">
              A version is kept every 5 minutes while you edit, and when you leave the note. History starts with
              this update; earlier edits can't be recovered.
            </p>
          </div>
        )}
        {list.map((v) => {
          const selected = v.id === selectedVersionId;
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => onSelect(selected ? null : v.id)}
              aria-pressed={selected}
              className={cn(
                "flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left",
                selected ? "bg-accent-subtle" : "hover:bg-muted",
              )}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="text-[13px] font-medium">{versionTime(v.createdAt, now)}</span>
                <SourceBadge source={v.source} isDraft={v.isDraft} />
              </span>
              <span className="flex w-full items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span className="min-w-0 truncate">{v.title || "Untitled"}</span>
                <span className="shrink-0">{versionSize(v.byteLen)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

/** The selected version, read-only, in the editor's place. */
export function NoteVersionPreview({
  noteId,
  versionId,
  restoring,
  onRestore,
  onBack,
  now = Date.now(),
}: {
  noteId: string;
  versionId: string;
  restoring: boolean;
  onRestore: (version: ObjectVersionResponse) => void;
  onBack: () => void;
  now?: number;
}) {
  const version = useNoteVersion(noteId, versionId);
  // A markdown version's images are `tsr-att://id` references, resolved the way
  // NoteEditor resolves them.
  const attachments = useAttachments(version.data?.contentFormat === "markdown" ? noteId : null);
  const v = version.data;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
        <span className="flex min-w-0 items-center gap-2 text-[12.5px]">
          <History className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {v ? (
            <>
              <span className="min-w-0 truncate">
                Version from <strong className="font-medium">{versionTime(v.createdAt, now)}</strong>
              </span>
              <SourceBadge source={v.source} isDraft={v.isDraft} />
            </>
          ) : (
            <span className="text-muted-foreground">Loading version…</span>
          )}
        </span>
        <span className="flex shrink-0 gap-1.5">
          <Button variant="outline" size="sm" onClick={onBack} disabled={restoring}>
            Back to current
          </Button>
          <Button size="sm" onClick={() => v && onRestore(v)} disabled={!v || restoring}>
            <RotateCcw /> {restoring ? "Restoring…" : "Restore this version"}
          </Button>
        </span>
      </div>
      {version.isError && (
        <p className="text-[12.5px] text-destructive">Couldn't load this version: {String(version.error)}</p>
      )}
      {v && attachments.isLoading === false && (
        <ReadOnlyDoc key={v.id} version={v} attachments={attachments.data ?? []} />
      )}
    </div>
  );
}

function ReadOnlyDoc({
  version,
  attachments,
}: {
  version: ObjectVersionResponse;
  attachments: { id: string; filePath: string }[];
}) {
  const doc = useMemo(
    () =>
      versionDoc(version, (id) => {
        const att = attachments.find((a) => a.id === id);
        return att ? convertFileSrc(att.filePath) : null;
      }),
    [version, attachments],
  );
  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: false,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
        VersionImage,
        // In the schema so a wikilink in an old version renders; no suggestions here.
        Wikilink.configure({ getObjects: () => [], onNavigate: () => {} }),
      ],
      content: doc,
    },
    [version.id],
  );
  return (
    <div aria-label="Version content (read-only)" className="opacity-95">
      <EditorContent editor={editor} />
    </div>
  );
}
