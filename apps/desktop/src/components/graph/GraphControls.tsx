import type { ReactNode } from "react";
import { Minus, Pause, Play, Plus, RotateCcw, RotateCw } from "lucide-react";
import type { GraphAction } from "../../graph/contract";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";

const quiet = "text-muted-foreground hover:text-foreground";

/** The strip under the drawing: what is in it on the left, how to move it on the right. */
export default function GraphControls({
  total,
  autoRotate,
  reducedMotion,
  settingsOpen,
  onSettingsOpen,
  onAutoRotate,
  onAction,
  phone,
}: {
  total: number;
  autoRotate: boolean;
  /** Windows' own "no animations" setting wins over the saved preference. */
  reducedMotion: boolean;
  settingsOpen: boolean;
  onSettingsOpen: (open: boolean) => void;
  onAutoRotate: (on: boolean) => void;
  onAction: (action: GraphAction) => void;
  /** The phone sync pill, in the corner it has on the Inbox. */
  phone?: ReactNode;
}) {
  const turning = autoRotate && !reducedMotion;
  const rotateLabel = reducedMotion
    ? "Auto-rotate is off while the system reduces motion"
    : turning
      ? "Pause auto-rotate"
      : "Start auto-rotate";
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 px-4 text-sm">
      <Popover open={settingsOpen} onOpenChange={onSettingsOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="xs" className={`-ml-1.5 ${quiet}`}>
            Graph settings
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" className="w-72 rounded-lg p-3.5 data-[state=closed]:hidden">
          <div className="flex items-start justify-between gap-4">
            <label htmlFor="graph-auto-rotate" className="text-base">
              Auto-rotate
              <span className="block text-sm text-muted-foreground">
                {reducedMotion
                  ? "Off while the system reduces motion."
                  : "Turns the whole Vault slowly while you are not using it."}
              </span>
            </label>
            <Switch
              id="graph-auto-rotate"
              checked={turning}
              disabled={reducedMotion}
              onCheckedChange={onAutoRotate}
              className="mt-0.5"
            />
          </div>
          <dl className="mt-3 mb-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t pt-3 text-sm">
            {[
              ["Drag", "Turn"],
              ["Shift and drag", "Move"],
              ["Scroll", "Zoom"],
              ["Escape", "Step back"],
            ].map(([gesture, does]) => (
              <div key={gesture} className="contents">
                <dt className="text-muted-foreground">{gesture}</dt>
                <dd className="m-0">{does}</dd>
              </div>
            ))}
          </dl>
        </PopoverContent>
      </Popover>
      <span className="ml-1.5 shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
        {total.toLocaleString()} {total === 1 ? "Object" : "Objects"}
      </span>

      <div role="group" aria-label="Graph view" className="ml-auto flex shrink-0 items-center gap-0.5" data-tip-side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          className={quiet}
          disabled={reducedMotion}
          aria-label={rotateLabel}
          title={rotateLabel}
          onClick={() => onAutoRotate(!autoRotate)}
        >
          {turning ? <Pause /> : <Play />}
        </Button>
        <Button variant="ghost" size="icon-xs" className={quiet} aria-label="Turn left" title="Turn left" onClick={() => onAction("left")}>
          <RotateCcw />
        </Button>
        <Button variant="ghost" size="icon-xs" className={quiet} aria-label="Turn right" title="Turn right" onClick={() => onAction("right")}>
          <RotateCw />
        </Button>
        <Button variant="ghost" size="icon-xs" className={quiet} aria-label="Zoom out" title="Zoom out" onClick={() => onAction("out")}>
          <Minus />
        </Button>
        <Button variant="ghost" size="icon-xs" className={quiet} aria-label="Zoom in" title="Zoom in" onClick={() => onAction("in")}>
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          className={quiet}
          title="Show the whole Vault"
          onClick={() => onAction("fit")}
        >
          Fit all
        </Button>
      </div>
      {/* The pill gives way first when the strip is short: its name is cut, never the controls. */}
      {phone && (
        <div className="ml-2 flex min-w-0 [&>.board-pill]:min-w-0" data-tip-side="top">
          {phone}
        </div>
      )}
    </div>
  );
}
