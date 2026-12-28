import { useEffect, useMemo, useRef, useState } from "react";
import type { Collection } from "@tesseract/shared";
import { boxName } from "@tesseract/shared";
import type { NoteGroup } from "../lib/api";
import { notesCount, splitTicks } from "../lib/groupCards";
import { isPlainKey } from "../lib/plainKey";
import OtherBox from "./OtherBox";
import SidePanel from "./SidePanel";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

/** v0.49: notes that look like one thing, to be checked together: untick what doesn't belong, then answer once. */
export default function GroupCard({
  group,
  side,
  off,
  looked,
  touched,
  left,
  busy,
  all,
  titleOf,
  lineOf,
  onTouch,
  onTick,
  onLook,
  onYes,
  onNo,
  onSkip,
  onClose,
}: {
  group: NoteGroup;
  side: "left" | "right";
  /** The unticked notes. */
  off: ReadonlySet<string>;
  /** The note last looked at on the board. */
  looked: string | null;
  /** The user did something on this card. Enter on one nobody touched must not say yes: it would file a group unseen. */
  touched: boolean;
  /** How many groups are still to check, while going through them. */
  left?: number;
  busy: boolean;
  all: ReadonlyMap<string, Collection>;
  titleOf: (id: string) => string;
  lineOf: (id: string) => string;
  /** They scrolled the list or typed a name. A tick and a look say so themselves. */
  onTouch: () => void;
  onTick: (ids: readonly string[], on: boolean) => void;
  onLook: (id: string) => void;
  /** `into`: an existing box instead of the group's own. */
  onYes: (name: string, into?: { id: string; name: string }) => void;
  onNo: () => void;
  onSkip: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(group.name);
  const { noteIds } = splitTicks(group, off);
  const ticked = noteIds.length;
  const suggested = group.suggestedBox ? all.get(group.suggestedBox) : undefined;
  const taken = useMemo(() => new Set([group.boxId ?? "", group.suggestedBox ?? ""]), [group.boxId, group.suggestedBox]);
  // An emptied field keeps the name that was offered. Without one there is nothing to call the box.
  const canSay = !busy && ticked > 0 && (name.trim() || group.name) !== "";

  const yes = () => canSay && onYes(name);
  const putInSuggested = () => suggested && !busy && ticked > 0 && onYes(name, { id: suggested.id, name: boxName(suggested) });
  /** Enter presses the button that stands out. Whoever typed a name wants the box with that name. */
  const renamed = name.trim() !== "" && name.trim() !== group.name.trim();
  const enter = () => touched && (suggested && !renamed ? putInSuggested() : yes());
  const enterRef = useRef(enter);
  enterRef.current = enter;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !isPlainKey(e) || (e.target as HTMLElement | null)?.closest?.("button, a, [role=combobox]")) return;
      e.preventDefault();
      enterRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (looked) list.current?.querySelector(`[data-note-id="${CSS.escape(looked)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [looked]);
  // Where the list stands after a render, so that only the user's own scrolling counts as such.
  const stands = useRef(0);
  useEffect(() => {
    stands.current = list.current?.scrollTop ?? 0;
  });

  return (
    <SidePanel label="Notes to check" side={side} className="group-card" takeFocus onClose={onClose}>
      <h2 tabIndex={-1} aria-describedby="group-card-about group-card-order">
        Do these belong together?
      </h2>
      <p id="group-card-about" className="sr-only">
        {[group.name, notesCount(group.notes.length), left !== undefined && `${left} left`].filter(Boolean).join(", ")}
      </p>
      <form
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          const on = e.target as HTMLInputElement;
          const tick = on.type === "checkbox";
          // Enter held down would answer the next card as well.
          if (e.repeat || tick || (on.tagName === "INPUT" && !touched)) e.preventDefault();
          if (tick && !e.repeat) enter();
        }}
        // Only Enter in the name field gets here: no button submits.
        onSubmit={(e) => {
          e.preventDefault();
          enter();
        }}
      >
        <label className="group-name">
          <span>
            Box name
            {left !== undefined && <span className="box-choices-left">{left === 1 ? "1 group left" : `${left} groups left`}</span>}
          </span>
          <Input
            value={name}
            placeholder={group.name || "e.g. Recipes"}
            onChange={(e) => {
              setName(e.target.value);
              onTouch();
            }}
          />
        </label>
        {group.notes.length > 1 && (
          <p id="group-card-order" className="group-order">
            The ones that may not fit are at the top.
          </p>
        )}
        <ul ref={list} aria-label="Notes" onScroll={(e) => e.currentTarget.scrollTop !== stands.current && onTouch()}>
          {/* In the order Rust gave: the one that fits least comes first. Someone who says yes without looking makes
              the boxes worse than asking nothing, so the doubtful ones must be in view. Never sort them again. */}
          {group.notes.map(({ objectId: id, inBox }) => {
            const on = !off.has(id);
            const title = titleOf(id);
            const line = on ? [group.boxId && !inBox && "Not in the box yet", lineOf(id)].filter(Boolean).join(" · ") : inBox ? "Comes out of the box" : "Stays loose";
            return (
              <li key={id} data-note-id={id} className={(on ? "" : "off") + (looked === id ? " looked" : "")}>
                <label>
                  <input type="checkbox" checked={on} disabled={busy} aria-label={title} onChange={(e) => onTick([id], e.target.checked)} />
                </label>
                <button type="button" title="Show it on the board" onClick={() => onLook(id)}>
                  <span className={"group-note-title" + (line ? "" : " alone")}>{title}</span>
                  {line && <span className="group-note-line">{line}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="group-answers">
          {suggested ? (
            <Button type="button" className="group-suggested" disabled={busy || ticked === 0} title={`Put in ${boxName(suggested)}`} data-tip-cut onClick={putInSuggested}>
              <span>Put in {boxName(suggested)}</span> <span className="group-count">{ticked}</span>
            </Button>
          ) : (
            <Button type="button" disabled={!canSay} onClick={yes}>
              Yes, one box <span className="group-count">{ticked}</span>
            </Button>
          )}
          <div>
            {suggested && (
              <Button type="button" variant="outline" disabled={!canSay} onClick={yes}>
                Yes, a new box
              </Button>
            )}
            <OtherBox
              all={all}
              except={taken}
              label={suggested ? "Another box" : "Put in"}
              disabled={busy || ticked === 0}
              onChoose={(id, to) => onYes(name, { id, name: to })}
            />
          </div>
          <div>
            <Button type="button" variant="outline" disabled={busy} title="You won’t be asked about this group again" onClick={onNo}>
              No, not a group
            </Button>
            <Button type="button" variant="ghost" disabled={busy} title="You’ll be asked again next time" onClick={onSkip}>
              Not now
            </Button>
          </div>
        </div>
      </form>
    </SidePanel>
  );
}
