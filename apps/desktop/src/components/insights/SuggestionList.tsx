import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Folder, Tag } from "lucide-react";
import type { CollectionTagPayload, ImportPlacementPayload, Insight, TagDuplicatePayload } from "@tesseract/shared";
import { listGroups, pairOf, type ListGroup } from "../../lib/insightGroups";
import { titleFor } from "../../lib/objectTitle";
import { useAllTags, useObject } from "../../lib/queries";
import { cn } from "../../lib/utils";
import TypeIcon from "../TypeIcon";
import { quietLink } from "./quiet";
import { folderTag } from "./words";

/** Rows a group starts with, so that every heading is in sight at once. */
const FIRST = 4;
/** How many more each press adds. Every pair's row reads its Object. */
const PAGE = 30;

/** A row's icon and name. The icon says what it is; without one every line looked alike. */
function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="truncate">{children}</span>
    </span>
  );
}

function PairName({ id }: { id: string }) {
  const q = useObject(id);
  return (
    <Line icon={q.data && <TypeIcon type={q.data.type} size={16} />}>
      {q.data ? titleFor(q.data) : q.isPending ? "…" : "Missing item"}
    </Line>
  );
}

function TwinNames({ ids }: { ids: readonly string[] }) {
  const tags = useAllTags().data;
  return <Line icon={<Tag strokeWidth={1.75} />}>{ids.map((id) => tags?.find((t) => t.id === id)?.name ?? "…").join(" and ")}</Line>;
}

/** What a suggestion is called in the list: the first of a pair, or the tag or folder it is about. */
function Name({ insight }: { insight: Insight }) {
  switch (insight.kind) {
    case "collection_tag":
      return <Line icon={<Tag strokeWidth={1.75} />}>{folderTag(insight.payload as CollectionTagPayload)}</Line>;
    case "tag_duplicate":
      return <TwinNames ids={(insight.payload as TagDuplicatePayload).tagIds} />;
    case "import_placement":
      return <Line icon={<Folder strokeWidth={1.75} />}>{(insight.payload as ImportPlacementPayload).collectionName}</Line>;
    default:
      return <PairName id={pairOf(insight)[0]} />;
  }
}

function Group({ group, currentId, onPick }: { group: ListGroup; currentId: string; onPick: (id: string) => void }) {
  const [asked, setAsked] = useState(FIRST);
  // The arrows can walk past the last row shown; the one on screen is always in the list.
  const at = group.insights.findIndex((i) => i.id === currentId);
  const shown = Math.max(asked, at + 1);
  const left = group.insights.length - shown;
  return (
    <section aria-label={group.label} className="mb-6">
      <h2 className="mx-2.5 mt-0 mb-1 text-xs font-medium text-muted-foreground">{group.label}</h2>
      {group.insights.slice(0, shown).map((insight) => {
        const current = insight.id === currentId;
        return (
          <button
            key={insight.id}
            type="button"
            data-row={insight.id}
            aria-current={current ? "true" : undefined}
            // One stop for the Tab key; Up and Down go from row to row.
            tabIndex={current ? 0 : -1}
            onClick={() => onPick(insight.id)}
            className={cn(
              "block w-full cursor-pointer rounded-md px-2.5 py-1.5 text-left text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              current ? "bg-accent font-medium text-foreground" : "text-foreground/85 hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <Name insight={insight} />
          </button>
        );
      })}
      {left > 0 && (
        <button type="button" className={cn(quietLink, "mt-1 ml-9 text-xs")} onClick={() => setAsked(shown + PAGE)}>
          Show more
        </button>
      )}
    </section>
  );
}

/** v0.40.4: every suggestion by name, beside the one being looked at, like the list in Notes.
 *  Names only, no counts and no buttons: the user found the earlier list too much like chores. */
export function SuggestionList({
  insights,
  currentId,
  onPick,
}: {
  insights: readonly Insight[];
  currentId: string;
  onPick: (id: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const row = (id: string) => nav.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
  useEffect(() => {
    const now = row(currentId);
    now?.scrollIntoView({ block: "nearest" });
    // The Left and Right keys move on too; the focus must not stay on a name that is no longer shown.
    if (now && document.activeElement?.matches("[data-row]") && nav.current?.contains(document.activeElement)) now.focus();
  }, [currentId]);

  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const rows = [...(nav.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const next = rows[rows.findIndex((r) => r.dataset.row === currentId) + by];
    if (!next?.dataset.row) return;
    next.focus();
    onPick(next.dataset.row);
  };

  return (
    <nav
      ref={nav}
      aria-label="Suggestions"
      onKeyDown={onKeyDown}
      className="w-64 shrink-0 overflow-y-auto border-r border-border px-3 pt-6 pb-6"
    >
      {listGroups(insights).map((group) => (
        <Group key={group.label} group={group} currentId={currentId} onPick={onPick} />
      ))}
    </nav>
  );
}
