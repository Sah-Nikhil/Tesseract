import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import type { TesseractObject } from "@tesseract/shared";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { objectLabel } from "../lib/search";

export interface WikilinkSuggestionListRef {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
}

// Popup rendered by the `[[` Suggestion utility (D1). Enter inserts the wikilink
// node; Escape is handled by the extension's onKeyDown before this ever sees it.
const WikilinkSuggestionList = forwardRef<
  WikilinkSuggestionListRef,
  SuggestionProps<TesseractObject, TesseractObject>
>(({ items, command }, ref) => {
  const [selected, setSelected] = useState(0);

  useEffect(() => setSelected(0), [items]);

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (event.key === "ArrowDown") {
        setSelected((i) => (items.length ? (i + 1) % items.length : 0));
        return true;
      }
      if (event.key === "ArrowUp") {
        setSelected((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
        return true;
      }
      if (event.key === "Enter") {
        const item = items[selected];
        if (item) command(item);
        return true;
      }
      return false;
    },
  }));

  return (
    <div
      style={{
        background: "var(--popover)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        boxShadow: "var(--shadow-md)",
        minWidth: 220,
        maxHeight: 260,
        overflowY: "auto",
        padding: "0.25rem",
      }}
    >
      {items.length === 0 && (
        <div style={{ padding: "0.375rem 0.5rem", fontSize: "var(--text-sm)", color: "var(--muted-foreground)" }}>
          No matching objects
        </div>
      )}
      {items.map((item, i) => (
        <div
          key={item.id}
          onMouseDown={(e) => {
            e.preventDefault();
            command(item);
          }}
          style={{
            padding: "0.375rem 0.5rem",
            borderRadius: 4,
            fontSize: "var(--text-sm)",
            cursor: "pointer",
            background: i === selected ? "var(--accent-subtle)" : "transparent",
            display: "flex",
            justifyContent: "space-between",
            gap: "0.5rem",
          }}
        >
          <span>{objectLabel(item)}</span>
          <span style={{ color: "var(--muted-foreground)", fontSize: "var(--text-sm)" }}>{item.type}</span>
        </div>
      ))}
    </div>
  );
});

WikilinkSuggestionList.displayName = "WikilinkSuggestionList";

export default WikilinkSuggestionList;
