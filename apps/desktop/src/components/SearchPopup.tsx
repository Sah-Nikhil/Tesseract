import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { TesseractObject } from "@tesseract/shared";
import { useQuickSearch } from "../lib/queries";
import { summarize } from "../lib/tiptap";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import TypeIcon from "./TypeIcon";

function titleFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).title || "New note";
  if (o.type === "bookmark") return o.title || o.content || "Bookmark";
  return o.title || o.aiTitle || o.type.replace("_", " ");
}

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
                <span className="ml-auto text-xs tracking-widest text-muted-foreground">Enter</span>
              </CommandItem>
            )}
            {results.map((o) => (
              <CommandItem key={o.id} value={o.id} onSelect={() => onOpenObject(o)}>
                <TypeIcon type={o.type} size={15} />
                <span className="truncate">{titleFor(o)}</span>
                <span className="ml-auto text-xs text-muted-foreground">{o.type.replace("_", " ")}</span>
              </CommandItem>
            ))}
          </CommandList>
          <div className="border-t px-4 py-2 text-[11px] text-muted-foreground">
            Enter for full results · Esc to close
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
