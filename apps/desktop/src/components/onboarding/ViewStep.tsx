import type { ReactNode } from "react";
import { Check } from "lucide-react";
import type { MainView } from "../../lib/api";
import { cn } from "../../lib/utils";
import { StepHeading } from "./steps";
import { SampleGraphView } from "./tour/GraphDemo";
import { SampleCardFace } from "./tour/parts";
import { CARDS, NEW_NOTE, NOTE_SPOT, sampleObject } from "./tour/sample";

const NOTE = { object: sampleObject("keys", "note", NEW_NOTE), ...NOTE_SPOT };

const MiniInbox = () => (
  <div className="onb-ground absolute inset-0">
    <div className="absolute top-[calc(50%-134px)] left-1/2 h-[268px] w-[504px] -translate-x-1/2 scale-[0.66]">
      {[...CARDS, NOTE].map((c) => (
        <div key={c.object.id} className="board-card" style={{ transform: `translate(${c.x}px, ${c.y}px)` }}>
          <SampleCardFace object={c.object} />
        </div>
      ))}
    </div>
  </div>
);
const nothing = () => {};

/** Board and Map are said here only: the rest of the app calls them the Inbox and the Graph. */
const VIEWS: { view: MainView; name: string; what: string; picture: ReactNode }[] = [
  { view: "inbox", name: "Board", what: "Up close", picture: <MiniInbox /> },
  { view: "graph", name: "Map", what: "The big picture", picture: <SampleGraphView selected={null} onSelect={nothing} /> },
];

/** v0.43.1: the main view. Nothing is picked beforehand: `FirstRun` waits for it. */
export function ViewStep({ view, onView }: { view: MainView | null; onView: (v: MainView) => void }) {
  return (
    <div className="onb-in m-auto w-full max-w-4xl">
      <StepHeading id="onb-view">How do you like to work?</StepHeading>
      <div role="radiogroup" aria-labelledby="onb-view" className="mt-5 grid grid-cols-2 gap-4">
        {VIEWS.map((o) => (
          <label
            key={o.view}
            className={cn(
              "flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card transition-[background-color,box-shadow] duration-150",
              "has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-ring",
              view === o.view ? "bg-accent-subtle ring-2 ring-primary" : "hover:bg-accent",
            )}
          >
            <span className="relative block h-[min(18.75rem,45vh)] overflow-hidden border-b bg-background" aria-hidden inert>
              {o.picture}
            </span>
            <span className="flex h-12 items-center gap-2.5 px-4">
              <input
                type="radio"
                name="onb-view"
                className="sr-only"
                checked={view === o.view}
                onChange={() => onView(o.view)}
              />
              <span className="flex items-baseline gap-2.5">
                <span className="text-base font-medium">{o.name}</span>
                <span className="text-sm text-muted-foreground">{o.what}</span>
              </span>
              {view === o.view && <Check size={16} className="ml-auto text-accent-text" aria-hidden />}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
