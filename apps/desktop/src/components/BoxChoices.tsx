import { useEffect, useMemo, useState } from "react";
import type { Collection } from "@tesseract/shared";
import { boxName } from "@tesseract/shared";
import type { OfferedBox } from "../lib/useBoxChoices";
import { isPlainKey } from "../lib/plainKey";
import { Button } from "./ui/button";
import OtherBox from "./OtherBox";
import TextPromptDialog from "./TextPromptDialog";

/** v0.48 (ADR-0067): the boxes a loose note could go into, best first. One click, or its number key;
 *  a box inside one of them is one click too. */
export default function BoxChoices({
  boxes,
  all,
  countIn,
  left,
  busy,
  onFile,
  onNew,
  onLeave,
}: {
  boxes: OfferedBox[];
  all: ReadonlyMap<string, Collection>;
  countIn: ReadonlyMap<string, number>;
  /** How many notes are still to file, while going through them one by one. */
  left?: number;
  busy: boolean;
  onFile: (box: string, name: string) => void;
  onNew: (name: string) => void;
  onLeave: () => void;
}) {
  const [naming, setNaming] = useState(false);
  const offered = useMemo(() => new Set(boxes.flatMap((b) => [b.box.id, ...b.parts.map((p) => p.id)])), [boxes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainKey(e)) return;
      const box = boxes[Number(e.key) - 1]?.box;
      if (!box) return;
      e.preventDefault();
      onFile(box.id, boxName(box));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boxes, onFile]);

  return (
    <section className="box-choices" aria-label="Where it could go">
      <h3>
        Where does it go?
        {left !== undefined && <span className="box-choices-left">{left} left</span>}
      </h3>
      {boxes.map(({ box, parts }, i) => (
        <div key={box.id}>
          <Button variant="outline" className="box-choice" disabled={busy} onClick={() => onFile(box.id, boxName(box))}>
            <kbd>{i + 1}</kbd>
            <span className="box-choice-name">{boxName(box)}</span>
            <span className="box-choice-count">{countIn.get(box.id) ?? 0}</span>
          </Button>
          {parts.length > 0 && (
            <div className="box-choice-parts" role="group" aria-label={`Inside ${boxName(box)}`}>
              {parts.map((p) => (
                <Button key={p.id} size="xs" variant="outline" disabled={busy} onClick={() => onFile(p.id, `${boxName(box)} › ${boxName(p)}`)}>
                  {boxName(p)}
                </Button>
              ))}
            </div>
          )}
        </div>
      ))}
      <OtherBox all={all} except={offered} label="Another box" disabled={busy} onChoose={onFile} />
      <div className="tie-foot">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setNaming(true)}>
          New box…
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} title="It stays in no box, and you won’t be asked again" onClick={onLeave}>
          Leave loose
        </Button>
      </div>
      <TextPromptDialog
        open={naming}
        onOpenChange={setNaming}
        title="New box"
        description="The note goes into it. Notes like it will be offered this box."
        label="Box name"
        placeholder="e.g. Recipes"
        confirmLabel="Create and file"
        onConfirm={onNew}
      />
    </section>
  );
}
