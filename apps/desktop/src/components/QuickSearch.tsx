import type { ReactNode } from "react";
import { Folder, Search } from "lucide-react";
import type { Collection, TesseractObject } from "@tesseract/shared";
import { titleFor } from "../lib/objectTitle";
import { objectTypeLabel } from "../lib/objectTypeLabel";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import TypeIcon from "./TypeIcon";

/**
 * The quick search field and its results, without the search itself: `SearchPopup` gives it the
 * Vault's, the tour (v0.43) a sample's.
 */
export function QuickSearch({
  query,
  onQueryChange,
  collections = [],
  onOpenCollection,
  results,
  onOpen,
  onSubmit,
  empty,
  autoFocus,
  children,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  /** Listed above the Objects. */
  collections?: readonly Pick<Collection, "id" | "name">[];
  onOpenCollection?: (id: string) => void;
  results: readonly TesseractObject[];
  onOpen: (o: TesseractObject) => void;
  /** The full search, offered first so that Enter runs it. */
  onSubmit?: (query: string) => void;
  /** Said when there are no results. */
  empty?: ReactNode;
  autoFocus?: boolean;
  /** Under the results. */
  children?: ReactNode;
}) {
  const words = query.trim();
  return (
    // Results come ranked: don't let cmdk re-filter or re-sort them.
    <Command shouldFilter={false}>
      <CommandInput autoFocus={autoFocus} value={query} onValueChange={onQueryChange} placeholder="Search your Vault…" />
      <CommandList>
        {empty && <CommandEmpty>{empty}</CommandEmpty>}
        {words && onSubmit && (
          <CommandItem value="__submit" onSelect={() => onSubmit(words)}>
            <Search className="size-4" />
            <span>Search for “{words}”</span>
            <kbd className="ml-auto rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px] text-muted-foreground">Enter</kbd>
          </CommandItem>
        )}
        {collections.map((c) => (
          <CommandItem key={c.id} value={`collection:${c.id}`} onSelect={() => onOpenCollection?.(c.id)}>
            <Folder size={16} strokeWidth={1.75} />
            <span className="truncate">{c.name}</span>
            <span className="ml-auto shrink-0 pl-2 text-sm text-muted-foreground">Collection</span>
          </CommandItem>
        ))}
        {results.map((o) => (
          <CommandItem key={o.id} value={o.id} onSelect={() => onOpen(o)}>
            <TypeIcon type={o.type} size={16} />
            <span className="truncate">{titleFor(o)}</span>
            <span className="ml-auto shrink-0 pl-2 text-sm text-muted-foreground">{objectTypeLabel(o.type)}</span>
          </CommandItem>
        ))}
      </CommandList>
      {children}
    </Command>
  );
}
