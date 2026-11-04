import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import * as api from "../lib/api";
import { useResolvedTheme } from "../lib/theme";

// Same untyped Excalidraw boundary as `components/ObjectCard.tsx`'s DrawingThumb —
// see the note there. The scene is `JSON.parse`d out of `objects.content` and handed
// straight back to `<Excalidraw>`; this screen never inspects an element's shape, so
// there is nothing a type would protect here that `Array.isArray` does not.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */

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
    api
      .getObject(drawingId)
      .then((o) => {
        if (!alive) return;
        let els: any[] = [];
        try {
          els = o.content ? JSON.parse(o.content) : [];
        } catch {
          els = [];
        }
        setInitial({ elements: Array.isArray(els) ? els : [] });
      })
      // Was an unhandled rejection: a failed load left `initial` null forever, so
      // the screen sat on its loading state with nothing said. The JSON parse above
      // has always been guarded; the IPC call itself never was.
      .catch((e: unknown) => {
        if (alive) toast.error(`Couldn't open drawing: ${String(e)}`);
      });
    return () => {
      alive = false;
    };
  }, [drawingId]);

  const save = useCallback(
    (elements: any[]) => {
      void api.updateObject(drawingId, { content: JSON.stringify(elements) });
      // refresh the board card thumbnail
      void qc.invalidateQueries({ queryKey: ["canvasObjects"] });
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
          {/* v0.31.1: "Back", not "Inbox": since v0.17 this pops the stack, so from a
              Custom Canvas it returns to that canvas. */}
          <ArrowLeft size={13} /> Back
        </button>
        <strong style={{ fontSize: 13, fontWeight: "var(--font-weight-medium)" }}>Drawing</strong>
        <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          Sketch here — saved automatically.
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
