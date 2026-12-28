import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import "./ties.css";

/** The panel at the side of the Inbox: what a card is tied to (v0.44), or a question about notes (v0.49). */
export default function SidePanel({
  label,
  side,
  className,
  takeFocus,
  onClose,
  onSize,
  children,
}: {
  label: string;
  side: "left" | "right";
  className?: string;
  /** Put the keyboard on its heading when it opens, so that a screen reader says it. */
  takeFocus?: boolean;
  onClose: () => void;
  /** Its height, so that lines and chips keep clear of it. */
  onSize?: (h: number) => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The canvas zooms on every wheel event under it, with a native listener.
    const keep = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener("wheel", keep);
    const ro = new ResizeObserver(() => onSize?.(el.offsetHeight));
    ro.observe(el);
    return () => {
      el.removeEventListener("wheel", keep);
      ro.disconnect();
    };
  }, [onSize]);
  const focusFirst = useRef(takeFocus);
  useEffect(() => {
    if (focusFirst.current) ref.current?.querySelector("h2")?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      ref={ref}
      className={`tie-panel ${side}${className ? ` ${className}` : ""}`}
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button type="button" className="tie-close" aria-label="Close" title="Close" onClick={onClose}>
        <X size={16} />
      </button>
      {children}
    </aside>
  );
}
