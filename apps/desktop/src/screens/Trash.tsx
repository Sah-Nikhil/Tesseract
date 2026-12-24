import { useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2, Undo2 } from "lucide-react";
import type { TesseractObject } from "@tesseract/shared";
import { Button } from "@/components/ui/button";
import { invalidateObjectViews, usePurgeObjectNow, useRestoreObject, useTrash } from "../lib/queries";
import * as api from "../lib/api";
import { summarize } from "../lib/tiptap";
import { titleFor } from "../lib/objectTitle";
import { shortDate } from "../lib/shortDate";
import TypeIcon from "../components/TypeIcon";
import TrashCanvasChildren from "../components/TrashCanvasChildren";
import { confirmAction } from "../lib/confirm";
import { objectTypeLabel } from "../lib/objectTypeLabel";

const TRASH_RETENTION_DAYS = 15; // D1 — mirrors trash::TRASH_RETENTION_DAYS
const DAY_MS = 86_400_000;

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function snippetFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).snippet;
  return o.aiSummary ?? "";
}

// §8 item 5: boundary is on *elapsed* time — 14.9 days elapsed (0.1 days left)
// reads as "Purges tomorrow", not a fractional/negative count.
function daysRemainingLabel(deletedAt: number): string {
  const elapsedMs = Date.now() - deletedAt;
  const remainingDays = (TRASH_RETENTION_DAYS * DAY_MS - elapsedMs) / DAY_MS;
  if (remainingDays <= 1) return "Purges tomorrow";
  return `${Math.ceil(remainingDays)} days remaining`;
}

// The Trash view (v0.8.5, ADR-0014): deleted Objects, restore, or purge now (D7).
// Read-only — no editing here, restore to edit (§5.2).
export default function Trash() {
  const qc = useQueryClient();
  const trashQ = useTrash();
  const restore = useRestoreObject();
  const purgeNow = usePurgeObjectNow();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [emptying, setEmptying] = useState(false);

  const items = trashQ.data ?? [];
  const selected = items.find((o) => o.id === selectedId) ?? null;

  const doRestore = (o: TesseractObject) =>
    restore.mutate(o.id, {
      onSuccess: () => {
        toast("Restored");
        if (selectedId === o.id) setSelectedId(null);
      },
    });

  const doPurge = async (o: TesseractObject) => {
    // v0.30.3: this guard used to be `window.confirm`, which never stopped anything in
    // the app (see lib/confirm.ts). It is the one confirm here that guards data loss.
    // Without its full stop, or a note's first sentence ends the title in `.”?`. A note
    // named only "..." keeps its name: this dialog must always say what it deletes.
    const name = titleFor(o);
    const ok = await confirmAction({
      title: `Permanently delete “${name.replace(/\.+$/, "") || name}”?`,
      description: "This cannot be undone.",
      okLabel: "Delete forever",
      danger: true,
    });
    if (!ok) return;
    purgeNow.mutate(o.id, {
      onSuccess: () => {
        toast("Permanently deleted");
        if (selectedId === o.id) setSelectedId(null);
      },
    });
  };

  const emptyTrash = async () => {
    if (
      !(await confirmAction({
        title: `Permanently delete all ${items.length} item${items.length === 1 ? "" : "s"} in Trash?`,
        description: "This cannot be undone.",
        okLabel: "Empty Trash",
        danger: true,
      }))
    )
      return;
    setEmptying(true);
    try {
      await Promise.all(items.map((o) => api.purgeObjectNow(o.id)));
      toast("Trash emptied");
      setSelectedId(null);
    } catch (e) {
      toast(`Empty Trash failed: ${String(e)}`);
    } finally {
      setEmptying(false);
      invalidateObjectViews(qc);
    }
  };

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <aside
        style={{
          width: 340,
          flexShrink: 0,
          borderRight: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: "14px 16px 10px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 style={{ fontSize: "var(--text-xl)", fontWeight: "var(--font-weight-semibold)", margin: 0, display: "flex", alignItems: "center", gap: 7 }}>
              <Trash2 size={15} /> Trash
            </h2>
            {items.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                className="text-destructive hover:text-destructive"
                title="Permanently delete everything in Trash"
                disabled={emptying}
                onClick={() => void emptyTrash()}
              >
                {emptying ? "Emptying…" : "Empty Trash"}
              </Button>
            )}
          </div>
          <p style={{ fontSize: "var(--text-base)", color: "var(--muted-foreground)", margin: "4px 0 0" }}>
            Deleted items stay here for {TRASH_RETENTION_DAYS} days.
          </p>
        </div>
        <div style={{ flex: 1, overflowY: "auto" }}>
          {items.length === 0 && (
            <p style={{ padding: "8px 16px", color: "var(--muted-foreground)", fontSize: "var(--text-base)" }}>Trash is empty.</p>
          )}
          {items.map((o) => (
            // v0.17: a trashed Custom Canvas took its children with it, and
            // `list_trash` hides them — so the row gets a disclosure showing what
            // one click actually swept up.
            <div key={o.id}>
            <div
              onClick={() => setSelectedId(o.id)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "8px 12px",
                cursor: "pointer",
                background: selectedId === o.id ? "var(--accent-subtle)" : "transparent",
              }}
            >
              <span style={{ color: "var(--muted-foreground)", display: "inline-flex" }}>
                <TypeIcon type={o.type} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontWeight: "var(--font-weight-medium)",
                    fontSize: "var(--text-base)",
                    lineHeight: "var(--text-base--line-height)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {titleFor(o)}
                </div>
                <div style={{ fontSize: "var(--text-sm)", lineHeight: "var(--text-sm--line-height)", color: "var(--muted-foreground)" }}>
                  Deleted {shortDate(o.deletedAt ?? 0)} · {daysRemainingLabel(o.deletedAt ?? 0)}
                </div>
              </div>
              <div style={{ display: "flex", gap: 2, flexShrink: 0 }}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  title="Restore"
                  onClick={(e) => {
                    e.stopPropagation();
                    doRestore(o);
                  }}
                >
                  <Undo2 />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground hover:text-destructive"
                  title="Delete permanently now"
                  onClick={(e) => {
                    e.stopPropagation();
                    void doPurge(o);
                  }}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
            {o.type === "custom_canvas" && <TrashCanvasChildren objectId={o.id} />}
            </div>
          ))}
        </div>
      </aside>

      <main style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 24 }}>
        {selected ? (
          <div style={{ maxWidth: 640 }}>
            <div style={{ fontSize: "var(--text-xl)", fontWeight: "var(--font-weight-semibold)", display: "flex", alignItems: "center", gap: 8 }}>
              <TypeIcon type={selected.type} size={18} color="var(--foreground)" /> {titleFor(selected)}
            </div>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)", margin: "6px 0 16px" }}>
              {objectTypeLabel(selected.type)} · Created {fmtDate(selected.createdAt)} · Deleted{" "}
              {fmtDate(selected.deletedAt ?? 0)} · {daysRemainingLabel(selected.deletedAt ?? 0)}
            </div>
            {snippetFor(selected) && (
              <p style={{ whiteSpace: "pre-wrap", fontSize: "var(--text-base)", lineHeight: 1.5 }}>{snippetFor(selected)}</p>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <Button variant="outline" size="sm" onClick={() => doRestore(selected)}>
                <Undo2 /> Restore
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => void doPurge(selected)}
              >
                <Trash2 /> Delete now
              </Button>
            </div>
            <p style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)", marginTop: 16 }}>
              Read-only preview — restore to edit.
            </p>
          </div>
        ) : (
          <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--muted-foreground)", fontSize: "var(--text-base)" }}>
            Select an item to preview.
          </div>
        )}
      </main>
    </div>
  );
}
