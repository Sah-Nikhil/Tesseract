import { useRef, useState, type PointerEvent } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { shortcutDef } from "../../../lib/shortcuts";
import { cn } from "../../../lib/utils";
import { PlayAgain, SampleCardFace } from "./parts";
import { CARDS, NEW_NOTE, NOTE_SPOT, sampleObject, type SampleCard } from "./sample";
import { typed, useScript } from "./useScript";

const TYPE_FROM = 1500;
const TYPE_EACH = 42;
/** Where a note is written, before it lands. */
const WRITING_AT = { x: 134, y: 96 };

/** Notes land in two columns under the cards that are there, never on one another. */
const spotFor = (notes: number) => ({ x: notes % 2 ? 0 : NOTE_SPOT.x, y: NOTE_SPOT.y + Math.ceil(notes / 2) * 82 });

export function CaptureScene({ noteShortcut }: { noteShortcut?: string }) {
  const [cards, setCards] = useState<SampleCard[]>(CARDS);
  /** The note being written, or null. */
  const [draft, setDraft] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const made = useRef(0);

  const land = (text: string) => {
    const id = `note-${++made.current}`;
    setDraft(null);
    setLanded(id);
    setCards((all) => {
      const notes = all.filter((c) => c.object.type === "note").length;
      return [...all, { object: sampleObject(id, "note", text.trim() || "New note"), ...WRITING_AT, ...spotFor(notes) }];
    });
  };
  const script = useScript(() => [
    [
      0,
      () => {
        setCards(CARDS);
        setDraft(null);
        setLanded(null);
      },
    ],
    [900, () => setDraft("")],
    ...typed(NEW_NOTE, TYPE_FROM, TYPE_EACH, setDraft),
    [TYPE_FROM + NEW_NOTE.length * TYPE_EACH + 500, () => land(NEW_NOTE)],
  ]);

  const take = () => {
    script.stop();
    // Whoever interrupts the typing gets the note, not half of it.
    if (draft !== null && !script.over) land(NEW_NOTE);
  };
  const drag = (card: SampleCard) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    take();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setHeld(card.object.id);
    const from = { x: e.clientX, y: e.clientY };
    // The board is drawn smaller in a narrow window.
    const scale = el.getBoundingClientRect().width / el.offsetWidth || 1;
    el.onpointermove = (m) =>
      setCards((all) =>
        all.map((c) =>
          c.object.id === card.object.id
            ? { ...c, x: card.x + (m.clientX - from.x) / scale, y: card.y + (m.clientY - from.y) / scale }
            : c,
        ),
      );
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      setHeld(null);
    };
  };
  const write = () => {
    take();
    setDraft("");
    window.setTimeout(() => field.current?.focus(), 60);
  };
  const add = (type: "bookmark" | "canvas_drawing") => {
    take();
    const n = ++made.current;
    const by = (n % 5) * 16;
    const title = type === "bookmark" ? "Six recipes for leftover rice" : "Drawing";
    setCards((all) => [...all, { object: sampleObject(`card-${n}`, type, title), x: 90 + by, y: 60 + by }]);
  };

  return (
    <div className="onb-ground onb-in absolute inset-0 @container">
      <div className="absolute top-2 left-2 z-10 flex rounded-[10px] bg-surface-floating p-1 shadow-md">
        <Button variant="ghost" size="sm" onClick={write}>
          <Plus /> Note
          <kbd className="ml-1 rounded-sm border bg-background px-1.5 font-sans text-xs text-muted-foreground">
            {noteShortcut ?? shortcutDef("create.note")?.defaultCombo}
          </kbd>
        </Button>
        <Button variant="ghost" size="sm" onClick={() => add("bookmark")}>
          <Plus /> Bookmark
        </Button>
        <Button variant="ghost" size="sm" onClick={() => add("canvas_drawing")}>
          <Plus /> Drawing
        </Button>
      </div>
      <PlayAgain show={script.over} onClick={script.play} />
      {/* 504px of cards, centred; smaller when the stage is narrower than that. */}
      <div
        className="absolute top-[calc(50%-116px)] left-1/2 w-[504px] -translate-x-1/2 origin-top @max-[530px]:scale-[0.82]"
        data-testid="capture-board"
      >
        {cards.map((c) => (
          <div
            key={c.object.id}
            data-glide={landed === c.object.id && held !== c.object.id ? "" : undefined}
            className={cn("board-card onb-card", held === c.object.id && "z-5 shadow-lg")}
            style={{ transform: `translate(${c.x}px, ${c.y}px)` }}
            onPointerDown={drag(c)}
          >
            <SampleCardFace object={c.object} />
          </div>
        ))}
        {draft !== null && (
          <div
            className="board-card onb-card onb-in z-10 cursor-default shadow-lg ring-2 ring-ring"
            style={{ left: WRITING_AT.x, top: WRITING_AT.y }}
          >
            <SampleCardFace
              object={sampleObject("draft", "note", "")}
              body={
                <div className="card-body">
                  <textarea
                    ref={field}
                    rows={2}
                    aria-label="New note"
                    placeholder="Write something"
                    className="card-title w-full resize-none bg-transparent outline-none select-text"
                    value={draft}
                    onPointerDown={script.stop}
                    onChange={(e) => {
                      script.stop();
                      setDraft(e.target.value);
                    }}
                    onBlur={() => script.over && land(draft)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== "Escape") return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.blur();
                    }}
                  />
                </div>
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
