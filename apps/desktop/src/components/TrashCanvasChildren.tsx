import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useCanvasTrashChildren } from "../lib/queries";
import TypeIcon from "./TypeIcon";

/**
 * v0.17: `list_trash` hides the children of a trashed Custom Canvas, so trashing a
 * 50-item canvas shows ONE row instead of 51 and restoring the host brings the
 * whole subtree back.
 *
 * Hidden isn't the same as invisible, though — you should still be able to see what
 * a single click swept up. This is the disclosure for exactly that: collapsed by
 * default, fetched only when opened, and read-only (a child has no independent
 * lifecycle while its host is in the Trash — restoring one on its own would strand
 * it on a canvas that is still deleted).
 */
export default function TrashCanvasChildren({ objectId }: { objectId: string }) {
  const [open, setOpen] = useState(false);
  const childrenQ = useCanvasTrashChildren(open ? objectId : null);
  const children = childrenQ.data ?? [];

  return (
    <div style={{ paddingLeft: "2.375rem" }}>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "0.25rem",
          border: "none",
          background: "none",
          padding: "0.125rem 0 0.5rem",
          cursor: "pointer",
          fontSize: "var(--text-sm)",
          color: "var(--muted-foreground)",
        }}
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        {open
          ? `Hide contents${childrenQ.isFetching ? "…" : ` (${children.length})`}`
          : "Show what went with it"}
      </button>

      {open && !childrenQ.isFetching && children.length === 0 && (
        <div style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)", paddingBottom: "0.5rem" }}>
          This canvas was empty.
        </div>
      )}

      {open &&
        children.map((c) => (
          <div
            key={c.id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.25rem 0",
              fontSize: "var(--text-sm)",
              color: "var(--muted-foreground)",
            }}
          >
            <TypeIcon type={c.type} size={16} />
            <span
              style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {c.title || c.aiTitle || c.type.replace("_", " ")}
            </span>
          </div>
        ))}
    </div>
  );
}
