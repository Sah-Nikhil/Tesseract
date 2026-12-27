import { CircleQuestionMark } from "lucide-react";
import { setShowTies, useShowTies } from "../lib/showTies";
import TieMark from "./TieMark";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Switch } from "./ui/switch";

/** v0.44: the "?" beside the lock: how to read a line, and the switch for all of them. */
export default function TieLegend() {
  const shown = useShowTies();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="canvas-lock" aria-label="How to read the lines" title="How to read the lines">
          <CircleQuestionMark size={14} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={10} className="tie-legend">
        <p>Click a card or a box to see its ties.</p>
        <dl>
          <dt>
            <TieMark strength="strong" direction="out" />
          </dt>
          <dd>One way: it points at the other</dd>
          <dt>
            <TieMark strength="strong" direction="both" />
          </dt>
          <dd>Both ways</dd>
          <dt>
            <TieMark strength="strong" direction="both" />
          </dt>
          <dd>Strong</dd>
          <dt>
            <TieMark strength="medium" direction="both" />
          </dt>
          <dd>Medium</dd>
          <dt>
            <TieMark strength="weak" direction="both" />
          </dt>
          <dd>Weak</dd>
          <dt>
            <span className="tie-number pending">1</span>
          </dt>
          <dd>Found for you, waits for your ✓ or ✕</dd>
        </dl>
        <label>
          Show ties
          <Switch checked={shown} onCheckedChange={setShowTies} />
        </label>
      </PopoverContent>
    </Popover>
  );
}
