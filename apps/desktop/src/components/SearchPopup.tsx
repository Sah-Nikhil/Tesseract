import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { TesseractObject } from "@tesseract/shared";
import { useQuickSearch } from "../lib/queries";
import { titleFor } from "../lib/objectTitle";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import TypeIcon from "./TypeIcon";
import { objectTypeLabel } from "../lib/objectTypeLabel";

// D11: Ctrl+K / rail icon entry point. Live dropdown = quick_search (FTS-only,
// D10) — the "Search for…" item (always first ⇒ Enter) hands off to the
// dedicated Search screen for the full hybrid pass.
export default function SearchPopup({
  onClose,
  onOpenObject,
  onSubmit,
}: {
  onClose: () => void;
  onOpenObject: (o: TesseractObject) => void;
  onSubmit: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query), 150);
    return () => window.clearTimeout(t);
  }, [query]);

  const quickQ = useQuickSearch(debounced, 6);
  const results = quickQ.data ?? [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="overflow-hidden p-0 top-[24vh]" showCloseButton={false}>
        <DialogHeader className="sr-only">
          <DialogTitle>Search</DialogTitle>
          <DialogDescription>Quick search across the Vault</DialogDescription>
        </DialogHeader>
        {/* results are DB-ranked (FTS) — don't let cmdk re-filter/re-sort them */}
        <Command shouldFilter={false}>
          <CommandInput
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Search your Vault…"
          />
          <CommandList>
            {debounced.trim() && (
              <CommandEmpty>No quick matches — Enter for full search.</CommandEmpty>
            )}
            {query.trim() && (
              <CommandItem value="__submit" onSelect={() => onSubmit(query.trim())}>
                <Search className="size-4" />
                <span>
                  Search for “{query.trim()}”
                </span>
                <kbd className="ml-auto rounded-[4px] border bg-background px-1.5 font-sans text-[11px] leading-[17px] text-muted-foreground">Enter</kbd>
              </CommandItem>
            )}
            {results.map((o) => (
              <CommandItem key={o.id} value={o.id} onSelect={() => onOpenObject(o)}>
                <TypeIcon type={o.type} size={15} />
                <span className="truncate">{titleFor(o)}</span>
                <span className="ml-auto shrink-0 pl-2 text-[12px] text-muted-foreground">{objectTypeLabel(o.type)}</span>
              </CommandItem>
            ))}
          </CommandList>
          <div className="flex items-center gap-1.5 border-t px-3.5 py-2 text-[12px] text-muted-foreground">
            <kbd className="rounded-[4px] border bg-background px-1.5 font-sans text-[11px] leading-[17px]">↑↓</kbd>
            to move
            <kbd className="ml-2 rounded-[4px] border bg-background px-1.5 font-sans text-[11px] leading-[17px]">Esc</kbd>
            to close
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
