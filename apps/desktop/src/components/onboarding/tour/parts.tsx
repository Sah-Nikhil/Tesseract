import { Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import ObjectCard from "../../ObjectCard";
import { cn } from "../../../lib/utils";
import { WAVE, type SampleCard } from "./sample";

export function PlayAgain({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <Button variant="ghost" size="sm" className="onb-in absolute top-2 right-2 z-20 text-muted-foreground" onClick={onClick}>
      <RotateCcw /> Play again
    </Button>
  );
}

/** A recording's player. `played` bars are lit; `recording` shows the red dot. */
export function SamplePlayer({ played = WAVE.length, recording = false }: { played?: number; recording?: boolean }) {
  const seconds = Math.round((played / WAVE.length) * 9);
  return (
    <div className="flex h-14 shrink-0 items-center gap-3.5 rounded-lg border bg-card px-3.5">
      <span
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-full",
          recording ? "bg-destructive/18" : "bg-accent-subtle text-accent-text",
        )}
      >
        {recording ? <span className="size-2.5 animate-pulse rounded-full bg-destructive" /> : <Play size={14} fill="currentColor" />}
      </span>
      <span className="flex h-7 min-w-0 flex-1 items-center gap-0.5" aria-hidden>
        {WAVE.map((h, i) => (
          <span
            key={i}
            className={cn(
              "min-w-px flex-1 rounded-xs transition-[scale,background-color] duration-300 ease-out",
              i < played ? "bg-accent-text" : "scale-y-25 bg-input",
            )}
            style={{ height: `${h * 100}%` }}
          />
        ))}
      </span>
      <span className="text-sm text-muted-foreground tabular-nums">0:0{seconds}</span>
    </div>
  );
}

const ShelfDrawing = () => (
  <svg viewBox="0 0 160 74" width="160" height="74" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
    <path d="M18 8V66M142 8V66M18 24H142M18 46H142M36 24V12H46V24M50 24V9H58V24M62 24V14H74V24M96 46V33H122V46M30 46V36H54V46" />
  </svg>
);

/** The Inbox's own card for a sample. The drawing's picture is given, not rendered by Excalidraw. */
export function SampleCardFace({ object, body }: { object: SampleCard["object"]; body?: React.ReactNode }) {
  const drawing = object.type === "canvas_drawing" && (
    <div className="card-drawing text-muted-foreground">
      <ShelfDrawing />
    </div>
  );
  return <ObjectCard object={object} body={body ?? (drawing || undefined)} />;
}
