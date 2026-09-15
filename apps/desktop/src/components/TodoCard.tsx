import type { CanvasObject } from "@tesseract/shared";
import * as api from "../lib/api";
import "./canvas-card.css";

/**
 * v0.17 D7: a standalone todo card is a real `task` Object plus an
 * `object_ext_task` row. Both have existed in the schema since `0001_init.sql`;
 * `task` has had **no UI at all** until now — this is its first consumer.
 *
 * The contrast that makes ADR-0001 concrete: a checklist typed *inside* a text
 * card is Tiptap `TaskList`/`TaskItem` nodes in that Note's body and creates no
 * Objects whatsoever. This card is one Object. Same visual, different model —
 * which is exactly why `docs/records/user_test.md` checks both directions.
 */
export default function TodoCard({
  object,
  onChanged,
}: {
  object: CanvasObject;
  onChanged?: () => void;
}) {
  // `extTask` is only populated on the sync-pull payload (v0.15 Part A2), never on
  // the desktop's own canvas listing — so status is read from the dedicated
  // `list_canvas_objects` join the screen passes down. Until that lands, an
  // unticked box is the correct default for a freshly created todo.
  const done = object.extTask?.status === "done";

  return (
    <div className={"todo-card" + (done ? " done" : "")}>
      <input
        type="checkbox"
        checked={done}
        aria-label={done ? "Mark as not done" : "Mark as done"}
        // The surface owns pointer-down for dragging — without this, pressing the
        // checkbox starts a card drag and the click never lands.
        onPointerDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          void api
            .setTaskStatus(object.id, e.target.checked ? "done" : "todo")
            .then(() => onChanged?.());
        }}
      />
      <div className="todo-title">{object.title || object.aiTitle || "Todo"}</div>
    </div>
  );
}
