import { useState } from "react";
import { ChevronDown, ChevronRight, ScanText } from "lucide-react";
import { tidyReading } from "../lib/drawingReading";

/** Open/shut is a per-machine convenience, nothing more. */
const OPEN_KEY = "tesseract-drawing-reading-open";

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * v0.39 (ADR-0057, plan Part 2 step 7): what Tesseract read in this drawing's picture, shown
 * read-only under the Drawing editor's header, so you can see why a drawing matched a search or
 * didn't. The words found, then what it shows — tidied, without the model's labels. "Not read
 * yet" while the picture waits for its reading; "Couldn't read this drawing" when reading it failed
 * for good (fix round 2, review R15); nothing at all when there is no reading and none pending
 * (the captioning model isn't installed, or the drawing is empty).
 */
export default function DrawingReading({
  reading,
  pending,
  failed = false,
}: {
  reading: string | null;
  pending: boolean;
  /** Fix round 2 (review R15): reading this drawing failed for good. */
  failed?: boolean;
}) {
  const [open, setOpen] = useState(readOpen);
  const tidy = tidyReading(reading);
  if (!tidy && !pending && !failed) return null;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // Private mode or blocked storage: it just won't be remembered.
    }
  };
  const Chevron = open ? ChevronDown : ChevronRight;
  const expandable = tidy !== null && !pending && !failed;
  return (
    <section
      aria-label="What Tesseract read"
      className="drawing-reading border-b border-border bg-card px-3 py-1.5 text-[12px] text-card-foreground"
    >
      <button
        type="button"
        onClick={expandable ? toggle : undefined}
        aria-expanded={expandable ? open : undefined}
        className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
      >
        {expandable && <Chevron size={13} />}
        <ScanText size={13} />
        <span>What Tesseract read</span>
        {pending && <span>· Not read yet</span>}
        {!pending && failed && <span>· Couldn't read this drawing</span>}
      </button>
      {open && expandable && (
        <div className="mt-1 flex max-h-[96px] flex-col gap-1 overflow-y-auto pl-[18px]">
          {tidy.kind === "parts" ? (
            <>
              {tidy.words.length > 0 && (
                <ul className="flex flex-wrap gap-1" aria-label="Words found">
                  {tidy.words.map((w, i) => (
                    <li
                      key={`${i}-${w}`}
                      className="rounded border border-border bg-muted px-1.5 py-px text-[12px] text-foreground"
                    >
                      {w}
                    </li>
                  ))}
                </ul>
              )}
              {tidy.shows && <p className="text-[12px] text-muted-foreground">{tidy.shows}</p>}
            </>
          ) : (
            <p className="whitespace-pre-wrap text-[12px] text-muted-foreground">{tidy.text}</p>
          )}
        </div>
      )}
    </section>
  );
}
