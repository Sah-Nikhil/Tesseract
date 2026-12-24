import { NodeViewWrapper } from "@tiptap/react";
import type { ReactNodeViewProps } from "@tiptap/react";
import { useQuery } from "@tanstack/react-query";
import * as api from "../lib/api";
import { titleFor } from "../lib/objectTitle";
import type { WikilinkExtensionOptions } from "./wikilink";

// D3: the chip's label re-resolves from the target's current title on every render
// (`label` attr is only the fallback if the target is gone — struck-through).
export default function WikilinkChip({ node, extension }: ReactNodeViewProps) {
  const objectId = node.attrs.objectId as string;
  const fallbackLabel = node.attrs.label as string;
  const options = extension.options as WikilinkExtensionOptions;

  const { data: object, isError } = useQuery({
    queryKey: ["object", objectId],
    queryFn: () => api.getObject(objectId),
    retry: false,
  });

  // v0.8.5 risk item: `get_object` deliberately doesn't filter `deleted_at` (the
  // Trash view / restore flow need to fetch a trashed Object too), so a trashed
  // target resolves successfully here — distinguish it from a truly-gone (purged
  // or never-existed) target rather than rendering it as fully alive and clickable.
  const trashed = !!object?.deletedAt;
  const gone = isError || trashed;
  // v0.31.1: the same name the target has everywhere else (`lib/objectTitle.ts`).
  const label = object ? (object.title ?? object.aiTitle ?? titleFor(object)) : fallbackLabel;

  return (
    <NodeViewWrapper as="span" style={{ display: "inline" }}>
      <span
        onClick={() => object && !trashed && options.onNavigate(object)}
        contentEditable={false}
        title={trashed ? "In Trash" : undefined}
        style={{
          display: "inline-block",
          padding: "0 0.25rem",
          borderRadius: 4,
          background: gone ? "var(--secondary)" : "var(--accent-subtle)",
          color: gone ? "var(--muted-foreground)" : "var(--accent-text)",
          textDecoration: gone ? "line-through" : "none",
          cursor: gone ? "default" : "pointer",
          fontSize: "0.95em",
        }}
      >
        {label}
        {trashed ? " (in Trash)" : ""}
      </span>
    </NodeViewWrapper>
  );
}
