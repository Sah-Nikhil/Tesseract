import type { ComponentType, KeyboardEvent } from "react";
import { Inbox, Mic, Search, Waypoints, type LucideIcon } from "lucide-react";
import { cn } from "../../../lib/utils";
import { CaptureScene } from "./CaptureScene";
import { GraphDemo } from "./GraphDemo";
import { SearchScene } from "./SearchScene";
import { VoiceScene } from "./VoiceScene";
import "../onboarding.css";

type Scene = ComponentType<{ noteShortcut?: string }>;
export const TOUR_PARTS: readonly { name: string; icon: LucideIcon; Scene: Scene }[] = [
  { name: "Capture", icon: Inbox, Scene: CaptureScene },
  { name: "Voice memos", icon: Mic, Scene: VoiceScene },
  { name: "Search", icon: Search, Scene: SearchScene },
  { name: "Graph", icon: Waypoints, Scene: GraphDemo },
];

/** See how it works: the parts on the left, the open one's demo on the right. */
export function Tour({ part, onPart, noteShortcut }: { part: number; onPart: (n: number) => void; noteShortcut?: string }) {
  const { Scene, name } = TOUR_PARTS[part];
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (part + by + TOUR_PARTS.length) % TOUR_PARTS.length;
    onPart(next);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
  };
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[11rem_minmax(0,1fr)] gap-4">
      <div role="tablist" aria-orientation="vertical" aria-label="Features" className="-ml-2.5 flex flex-col gap-0.5" onKeyDown={move}>
        {TOUR_PARTS.map((p, i) => (
          <button
            key={p.name}
            type="button"
            role="tab"
            id={`tour-tab-${i}`}
            aria-controls="tour-stage"
            aria-selected={i === part}
            tabIndex={i === part ? 0 : -1}
            onClick={() => onPart(i)}
            className={cn(
              "flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-base font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
              i === part ? "bg-accent-subtle text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <p.icon size={16} strokeWidth={1.75} /> {p.name}
          </button>
        ))}
      </div>
      {/* In the tab order itself: while a demo plays it can have nothing in it to stop at. */}
      <div
        id="tour-stage"
        role="tabpanel"
        tabIndex={0}
        aria-labelledby={`tour-tab-${part}`}
        className="relative min-h-0 overflow-hidden rounded-xl border bg-surface-raised outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <Scene key={name} noteShortcut={noteShortcut} />
      </div>
    </div>
  );
}
