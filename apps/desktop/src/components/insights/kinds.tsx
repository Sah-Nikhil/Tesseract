import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type {
  ApproveInsightOptions,
  CollectionTagPayload,
  DuplicatePayload,
  ImportPlacementPayload,
  Insight,
  RelationshipSuggestionPayload,
  RelationshipType,
  TagDuplicatePayload,
} from "@tesseract/shared";
import { titleFor } from "../../lib/objectTitle";
import { useAllTags, useObject } from "../../lib/queries";
import { RELATIONSHIP_TYPES, relationshipLabel } from "../../lib/relationships";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { card, choiceCard, ObjectCard } from "./ObjectCard";
import { folderTag, folderTagLine, importLine, whyConnected } from "./words";

/**
 * v0.40.4: what each kind of suggestion looks like and what can be answered. All five have the
 * same shape: a quiet line saying why, one or two soft cards, and the answers under them as plain
 * words. The answer itself is sent by `SuggestionView`.
 */
export interface KindProps {
  insight: Insight;
  /** Open an Object in the Inspector. */
  onOpenObject: (id: string) => void;
  onApprove: (options: ApproveInsightOptions) => void;
  onDismiss: () => void;
  /** Told when this suggestion needs the arrow keys and the space under the answers for itself. */
  onChoosing: (choosing: boolean) => void;
}

/** The first answer: a soft fill, where the others are only words. */
function First({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="bg-accent-subtle px-3 font-normal text-accent-text hover:bg-accent-subtle hover:text-accent-text hover:brightness-95 dark:hover:brightness-125"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const other = "px-3 font-normal text-muted-foreground";

function Other({
  children,
  onClick,
  title,
  buttonRef,
}: {
  children: ReactNode;
  onClick: () => void;
  title?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Button ref={buttonRef} variant="ghost" size="sm" className={other} title={title} onClick={onClick}>
      {children}
    </Button>
  );
}

function Why({ children }: { children: ReactNode }) {
  return (
    <p className="mx-auto mt-0 mb-4 line-clamp-2 max-w-140 text-center text-base text-balance text-muted-foreground">
      {children}
    </p>
  );
}

/** The answers. A held key or the second click of a double click never answers: the next
 *  suggestion is already under the pointer by then, and it would be answered unread. */
function Answers({ children }: { children: ReactNode }) {
  return (
    <div
      className="mt-4 flex flex-wrap items-center justify-center gap-1.5"
      onKeyDownCapture={(e) => {
        if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
      }}
      onClickCapture={(e) => {
        if (e.detail > 1) e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

/** Two cards joined by a thin line. The line gives way first when there is little room. */
const pair =
  "grid grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)] items-center @lg:grid-cols-[minmax(0,1fr)_1.875rem_minmax(0,1fr)]";
const Joined = () => <span aria-hidden className="h-px bg-accent-border/60" />;

function ObjectPair({ a, b, onOpenObject }: { a: string; b: string; onOpenObject: (id: string) => void }) {
  return (
    <div className={pair}>
      <div className={card}>
        <ObjectCard id={a} onOpen={() => onOpenObject(a)} />
      </div>
      <Joined />
      <div className={card}>
        <ObjectCard id={b} onOpen={() => onOpenObject(b)} />
      </div>
    </div>
  );
}

/** The two cards as a choice: click one, or move between them with the arrow keys. */
function PickOne({
  ids,
  picked,
  onPick,
  label,
  takeFocus,
  describedBy,
  children,
}: {
  ids: readonly [string, string];
  picked: string;
  onPick: (id: string) => void;
  label: string;
  /** Put the keyboard on the picked card when the choice appears. */
  takeFocus?: boolean;
  describedBy?: string;
  children: (id: string) => ReactNode;
}) {
  const cards = useRef(new Map<string, HTMLButtonElement | null>());
  useEffect(() => {
    if (takeFocus) cards.current.get(picked)?.focus();
    // Only when it appears; after that the arrow keys below move the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = picked === ids[0] ? ids[1] : ids[0];
    onPick(next);
    cards.current.get(next)?.focus();
  };
  const option = (id: string) => (
    <button
      ref={(el) => {
        cards.current.set(id, el);
      }}
      type="button"
      role="radio"
      aria-checked={picked === id}
      tabIndex={picked === id ? 0 : -1}
      className={cn("w-full", choiceCard(picked === id))}
      onClick={() => onPick(id)}
    >
      {children(id)}
    </button>
  );
  return (
    <div role="radiogroup" aria-label={label} aria-describedby={describedBy} className={pair} onKeyDown={onKeyDown}>
      {option(ids[0])}
      <Joined />
      {option(ids[1])}
    </div>
  );
}

export function LookAlikes({ insight, onOpenObject, onApprove, onDismiss, onChoosing }: KindProps) {
  const [a, b] = (insight.payload as DuplicatePayload).objectIds;
  const [merging, setMerging] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const objA = useObject(a).data;
  const objB = useObject(b).data;
  // The newer one, until the user picks.
  const survivor = chosen ?? (objA && objB && objB.createdAt > objA.createdAt ? b : a);
  const trashId = useId();
  const mergeButton = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);

  const choose = (on: boolean) => {
    setMerging(on);
    onChoosing(on);
    if (!on) {
      setChosen(null);
      cancelled.current = true;
    }
  };
  useEffect(() => {
    if (merging || !cancelled.current) return;
    cancelled.current = false;
    mergeButton.current?.focus();
  }, [merging]);

  if (merging) {
    return (
      <div
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          choose(false);
        }}
      >
        <Why>Keep which one?</Why>
        <PickOne ids={[a, b]} picked={survivor} onPick={setChosen} label="Keep which one?" describedBy={trashId} takeFocus>
          {(id) => <ObjectCard id={id} note={<span className="shrink-0">{id === survivor ? "Stays" : "To Trash"}</span>} />}
        </PickOne>
        <Answers>
          <First onClick={() => onApprove({ action: "merge", survivorId: survivor })}>Confirm merge</First>
          <Other onClick={() => choose(false)}>Cancel</Other>
        </Answers>
        {/* In the place of the arrows, so nothing moves when the choice opens. */}
        <p id={trashId} className="mx-auto mt-4 mb-0 flex min-h-7 max-w-140 items-center justify-center text-center text-sm text-balance text-muted-foreground">
          The other object moves to Trash (15 days to restore it if this was a mistake).
        </p>
      </div>
    );
  }
  return (
    <>
      <Why>These two look alike</Why>
      <ObjectPair a={a} b={b} onOpenObject={onOpenObject} />
      <Answers>
        <First onClick={() => onApprove({ action: "link" })}>Link them</First>
        <Other buttonRef={mergeButton} onClick={() => choose(true)}>
          Merge
        </Other>
        <Other onClick={onDismiss}>Not the same</Other>
      </Answers>
    </>
  );
}

export function Connection({ insight, onOpenObject, onApprove, onDismiss }: KindProps) {
  const payload = insight.payload as RelationshipSuggestionPayload;
  const [type, setType] = useState<RelationshipType>(payload.suggestedType);
  return (
    <>
      <Why>{whyConnected(payload.evidence)}</Why>
      <ObjectPair a={payload.from} b={payload.to} onOpenObject={onOpenObject} />
      <Answers>
        <First onClick={() => onApprove({ type })}>Connect them</First>
        <Select value={type} onValueChange={(v) => setType(v as RelationshipType)}>
          <SelectTrigger
            size="sm"
            aria-label="Relationship type"
            className="gap-1 border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RELATIONSHIP_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {relationshipLabel(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Other onClick={onDismiss}>Not connected</Other>
      </Answers>
    </>
  );
}

/** Names a card of several Objects lists before "and N more". */
const NAMED = 3;

function ObjectName({ id, onOpen }: { id: string; onOpen: () => void }) {
  const q = useObject(id);
  if (!q.data) return <>{q.isPending ? "…" : "Missing item"}</>;
  const name = titleFor(q.data);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={name}
      data-tip-cut
      className="block max-w-full cursor-pointer truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {name}
    </button>
  );
}

/** Several Objects a suggestion is about: up to three names on one soft card. */
function ObjectNames({ ids, onOpenObject }: { ids: string[]; onOpenObject: (id: string) => void }) {
  const more = ids.length - NAMED;
  return (
    <ul className={cn(card, "mx-auto my-0 max-w-104 list-none space-y-2 px-5 py-4 text-base")}>
      {ids.slice(0, NAMED).map((id) => (
        <li key={id} className="flex min-w-0 justify-center">
          <ObjectName id={id} onOpen={() => onOpenObject(id)} />
        </li>
      ))}
      {more > 0 && <li className="text-center text-sm text-muted-foreground">and {more} more</li>}
    </ul>
  );
}

/** v0.20.6 (ADR-0031): offering a folder's name as a Tag on what Sync filed there. The second
 *  answer is not "not now": it writes a Tag opt-out for each of these Objects. */
export function FolderTag({ insight, onOpenObject, onApprove, onDismiss }: KindProps) {
  const payload = insight.payload as CollectionTagPayload;
  return (
    <>
      <Why>{folderTagLine(payload)}</Why>
      <ObjectNames ids={payload.objectIds} onOpenObject={onOpenObject} />
      <Answers>
        <First onClick={() => onApprove({})}>Add tag</First>
        <Other onClick={onDismiss} title={`Never suggest the tag “${folderTag(payload)}” for these again`}>
          Never for these
        </Other>
      </Answers>
    </>
  );
}

export function TwinTags({ insight, onApprove, onDismiss }: KindProps) {
  const payload = insight.payload as TagDuplicatePayload;
  const [survivor, setSurvivor] = useState(payload.defaultSurvivorId);
  const tags = useAllTags().data;
  const nameOf = (id: string) => (tags ? (tags.find((t) => t.id === id)?.name ?? "a deleted tag") : "…");
  const [a, b] = payload.tagIds;
  return (
    <>
      <Why>
        {nameOf(a)} and {nameOf(b)} look like the same tag. Which name stays?
      </Why>
      <div className="mx-auto max-w-140">
        <PickOne ids={[a, b]} picked={survivor} onPick={setSurvivor} label="Which name stays?">
          {(id) => {
            const uses = payload.counts[id] ?? 0;
            return (
              <span className="block px-4 py-4 text-center">
                <span className="block truncate text-base font-semibold">{nameOf(id)}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {uses} use{uses === 1 ? "" : "s"} · {id === survivor ? "Stays" : "Goes away"}
                </span>
              </span>
            );
          }}
        </PickOne>
      </div>
      <Answers>
        <First onClick={() => onApprove({ survivorId: survivor })}>Merge tags</First>
        <Other onClick={onDismiss}>Keep both</Other>
      </Answers>
    </>
  );
}

/** v0.13 D8: one per imported folder, not one per note. */
export function ImportedFolder({ insight, onOpenObject, onApprove, onDismiss }: KindProps) {
  const payload = insight.payload as ImportPlacementPayload;
  return (
    <>
      <Why>{importLine(payload)}</Why>
      <ObjectNames ids={payload.objectIds} onOpenObject={onOpenObject} />
      <Answers>
        <First onClick={() => onApprove({})}>Keep placement (pin)</First>
        <Other onClick={onDismiss}>Let Sync decide</Other>
      </Answers>
    </>
  );
}
