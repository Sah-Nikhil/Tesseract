import type { ReactNode } from "react";
import { Search } from "lucide-react";
import type { TesseractObject } from "@tesseract/shared";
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
  results,
  onOpen,
  onSubmit,
  empty,
  autoFocus,
  children,
}: {
  query: string;
  onQueryChange: (q: string) => void;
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
