import { useEffect, useMemo, useState } from "react";
import type { Collection } from "@tesseract/shared";
import { boxName } from "@tesseract/shared";
import type { OfferedBox } from "../lib/useBoxChoices";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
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
  const others = useMemo(() => {
    const said = (c: Collection) => {
      const of = c.partOf && all.get(c.partOf);
      return of ? `${boxName(of)} › ${boxName(c)}` : boxName(c);
    };
    return [...all.values()]
      .filter((c) => !boxes.some((b) => b.box.id === c.id || b.parts.some((p) => p.id === c.id)))
      .map((c) => ({ id: c.id, name: said(c) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [all, boxes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable=true]")) return;
      if (document.querySelector("[role=dialog], [role=alertdialog], [role=listbox], .ctx-menu")) return;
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
      {others.length > 0 && (
        <Select value="" disabled={busy} onValueChange={(id) => onFile(id, others.find((o) => o.id === id)?.name ?? "")}>
          <SelectTrigger className="w-full" aria-label="Another box">
            <SelectValue placeholder="Another box…" />
          </SelectTrigger>
          <SelectContent>
            {others.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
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
