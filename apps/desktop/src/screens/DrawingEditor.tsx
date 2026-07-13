import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import * as api from "../lib/api";
import { useResolvedTheme } from "../lib/theme";

/* eslint-disable @typescript-eslint/no-explicit-any */

// A Canvas Drawing Object opens the full Excalidraw editor. The scene (elements)
// is stored in the Object's `content` (ADR-0010 refinement).
export default function DrawingEditor({
  drawingId,
  onBack,
}: {
  drawingId: string;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const theme = useResolvedTheme();
  const [initial, setInitial] = useState<{ elements: any[] } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<(() => void) | null>(null);

  useEffect(() => {
    let alive = true;
    api.getObject(drawingId).then((o) => {
      if (!alive) return;
      let els: any[] = [];
      try {
        els = o.content ? JSON.parse(o.content) : [];
      } catch {
        els = [];
      }
      setInitial({ elements: Array.isArray(els) ? els : [] });
    });
    return () => {
      alive = false;
    };
  }, [drawingId]);

  const save = useCallback(
    (elements: any[]) => {
      void api.updateObject(drawingId, { content: JSON.stringify(elements) });
      // refresh the board card thumbnail
      qc.invalidateQueries({ queryKey: ["canvasObjects"] });
    },
    [drawingId, qc],
  );

  const onChange = useCallback(
    (elements: readonly any[]) => {
      window.clearTimeout(timer.current);
      const snapshot = [...elements];
      pending.current = () => save(snapshot);
      timer.current = window.setTimeout(() => {
        pending.current?.();
        pending.current = null;
      }, 600);
    },
    [save],
  );

  const flush = useCallback(() => {
    if (pending.current) {
      window.clearTimeout(timer.current);
      pending.current();
      pending.current = null;
    }
  }, []);

  useEffect(() => flush, [flush]);

  const back = () => {
    flush();
    onBack();
  };

  if (!initial)
    return <div style={{ padding: 16 }}>Loading drawing…</div>;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "8px 12px",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <button onClick={back} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <ArrowLeft size={13} /> Inbox
        </button>
        <strong style={{ fontSize: 13 }}>Drawing</strong>
        <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          Sketch here — saved automatically. Back returns to the Inbox.
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <Excalidraw
          theme={theme}
          initialData={{ elements: initial.elements as any, scrollToContent: true }}
          onChange={(els) => onChange(els)}
        />
      </div>
    </div>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */
