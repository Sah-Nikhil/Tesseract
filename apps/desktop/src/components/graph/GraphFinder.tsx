import { useEffect, useMemo, useState } from "react";
import type { GraphEntry, GraphIndex } from "../../lib/graphIndex";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Folder, Inbox } from "lucide-react";
import TypeIcon from "../TypeIcon";

const LIMIT = 50;

export function EntryIcon({ entry, index, size = 14 }: { entry: GraphEntry; index: GraphIndex; size?: number }) {
  if (entry.kind === "inbox") return <Inbox size={size} strokeWidth={1.75} className="shrink-0 text-muted-foreground" />;
  if (entry.kind === "collection")
    return <Folder size={size} strokeWidth={1.75} className="shrink-0 text-muted-foreground" />;
  return <TypeIcon type={index.objects.get(entry.id ?? "")?.type ?? "note"} size={size} />;
}

/**
 * Finds an Object by name, labelled on the canvas or not, for the link picker. (Looking something
 * up is the search popup's job, `SearchPopup.tsx`.) The highlighted row lights its point up, so
 * two Objects with one name can be told apart by where they are as well as by the line under it.
 */
export default function GraphFinder({
  index,
  label,
  placeholder,
  emptyHint,
  excludeId,
  onPick,
  onHover,
  onEscape,
}: {
  index: GraphIndex;
  label: string;
  placeholder: string;
  /** Shown before anything is typed. */
  emptyHint: string;
  excludeId?: string;
  onPick: (key: string) => void;
  onHover: (key: string | null) => void;
  onEscape: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("");
  const typed = query.trim() !== "";
  const results = useMemo(
    () => (typed ? index.search(query, { limit: LIMIT, objectsOnly: true, excludeId }) : []),
    [index, query, typed, excludeId],
  );

  const activeKey = typed && results.some((r) => r.key === active) ? active : null;
  useEffect(() => {
    onHover(activeKey);
  }, [activeKey, onHover]);
  useEffect(() => () => onHover(null), [onHover]);

  return (
    <Command
      shouldFilter={false}
      label={label}
      value={active}
      onValueChange={setActive}
      className="bg-transparent"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // The screen's own Escape would step back through the focus history as well.
        e.preventDefault();
        e.stopPropagation();
        onEscape();
      }}
    >
      <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder={placeholder} aria-label={label} />
      <CommandList className="max-h-[min(320px,45vh)]">
        {results.map((entry) => (
          <CommandItem key={entry.key} value={entry.key} onSelect={() => onPick(entry.key)} className="items-start">
            <span className="mt-px">
              <EntryIcon entry={entry} index={index} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{entry.label}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {[entry.typeLabel, entry.location].filter(Boolean).join(" · ")}
              </span>
            </span>
          </CommandItem>
        ))}
        {results.length === 0 && (
          <p role="status" className="m-0 px-2 py-4 text-center text-sm text-muted-foreground">
            {typed ? `Nothing in the graph is called “${query.trim()}”.` : emptyHint}
          </p>
        )}
        {results.length === LIMIT && typed && (
          <p className="m-0 px-2 py-2 text-xs text-muted-foreground">
            The first {LIMIT} matches. Type more to narrow them down.
          </p>
        )}
      </CommandList>
    </Command>
  );
}
