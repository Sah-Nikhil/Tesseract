import { createContext, useContext, type ReactNode } from "react";

/** Set by `CanvasSurface` while its toolbar has no room for words. */
export const ToolbarNarrowContext = createContext(false);

/**
 * One button on a canvas toolbar: an icon and a word. On a narrow canvas the word leaves the
 * screen (`.board-narrow .tb-word`, canvas-surface.css) but stays the button's accessible name,
 * and becomes its tooltip.
 */
export default function ToolbarButton({
  icon,
  label,
  title,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  /** A tooltip for every width. Without one, only a narrow toolbar has it. */
  title?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const narrow = useContext(ToolbarNarrowContext);
  return (
    <button onClick={onClick} disabled={disabled} title={title ?? (narrow ? label : undefined)}>
      {icon}
      <span className="tb-word">{label}</span>
    </button>
  );
}
