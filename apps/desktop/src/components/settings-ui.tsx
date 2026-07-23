// v0.16: chrome shared by Settings.tsx's sections and by the sections that have
// grown big enough to live in their own file (KeyboardSection). Extracted here
// rather than exported from Settings.tsx so a section can import it without a
// circular import back through the screen that renders it.

import type { CSSProperties, ReactNode } from "react";

/** Shared card chrome (t3-style rounded surface, hairline border). */
export const cardStyle: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: "14px 16px",
  background: "var(--card)",
};

/**
 * Each settings area is its own page. This is the page heading — title +
 * one-line explanation — sitting above that page's controls.
 */
export function PageHeader({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <header style={{ marginBottom: 24 }}>
      <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>{title}</h1>
      {description && (
        <p
          style={{
            color: "var(--muted-foreground)",
            fontSize: 13,
            lineHeight: 1.55,
            margin: "6px 0 0",
            maxWidth: 620,
          }}
        >
          {description}
        </p>
      )}
    </header>
  );
}

/**
 * v0.16: one key of a shortcut combo. Plain CSS on tokens (no shadcn primitive
 * for this) — matches board.css/editor.css's convention for non-interactive chrome.
 */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      style={{
        display: "inline-block",
        minWidth: 20,
        padding: "2px 6px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        borderBottomWidth: 2,
        background: "var(--secondary)",
        color: "var(--foreground)",
        font: "500 11.5px/1.5 var(--font-mono, monospace)",
        textAlign: "center",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </kbd>
  );
}
