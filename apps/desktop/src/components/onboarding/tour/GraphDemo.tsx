import { useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { initialCamera, type GraphAction, type GraphCamera } from "../../../graph/contract";
import GraphCanvas from "../../../graph/GraphCanvas";
import { PlayAgain } from "./parts";
import { GRAPH, GRAPH_MEMO, graphPoint } from "./sample";
import { useScript } from "./useScript";

const NONE: readonly string[] = [];
type Act = ((action: GraphAction) => void) | null;

/** The app's own Graph, drawing the sample. */
export function SampleGraphView({ selected, onSelect, action }: { selected: string | null; onSelect: (key: string | null) => void; action?: RefObject<Act> }) {
  const camera = useRef<GraphCamera>({ ...initialCamera });
  const unused = useRef<Act>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  return (
    <GraphCanvas
      graph={GRAPH}
      grouping="overview"
      selected={selected}
      hovered={hovered}
      marked={NONE}
      onHover={setHovered}
      onSelect={onSelect}
      autoRotate={!selected}
      paused={false}
      cameraRef={camera}
      actionRef={action ?? unused}
    />
  );
}

export function GraphDemo() {
  const [selected, setSelected] = useState<string | null>(null);
  const action = useRef<Act>(null);
  const all = () => {
    setSelected(null);
    action.current?.("fit");
  };
  const script = useScript(() => [
    [0, all],
    [2600, () => setSelected(GRAPH_MEMO)],
  ]);
  const point = selected ? graphPoint(selected) : null;
  return (
    <div
      className="onb-in absolute inset-0 flex flex-col bg-background"
      onPointerDownCapture={script.stop}
      onWheelCapture={script.stop}
      // The Graph turns with the arrow keys too. Tab only passes through.
      onKeyDownCapture={(e) => e.key !== "Tab" && script.stop()}
    >
      <PlayAgain show={script.over} onClick={script.play} />
      <div className="relative min-h-0 flex-1 overflow-hidden" data-testid="tour-graph">
        <SampleGraphView selected={selected} onSelect={setSelected} action={action} />
      </div>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-t pr-2.5 pl-4 text-sm text-muted-foreground" role="status">
        <span className="truncate font-medium text-foreground">{point ? point.name : "Your Vault"}</span>
        <span className="shrink-0">
          {!point ? "Drag to turn" : point.links === null ? "" : `${point.links} linked ${point.links === 1 ? "Object" : "Objects"}`}
        </span>
        {point && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={all}>
            Fit all
          </Button>
        )}
      </div>
    </div>
  );
}
