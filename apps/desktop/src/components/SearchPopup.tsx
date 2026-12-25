import { useEffect, useState } from "react";
import type { TesseractObject } from "@tesseract/shared";
import { useQuickSearch } from "../lib/queries";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { QuickSearch } from "./QuickSearch";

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
      <DialogContent className="top-[10vh] translate-y-0 overflow-hidden p-0" showCloseButton={false}>
        <DialogHeader className="sr-only">
          <DialogTitle>Search</DialogTitle>
          <DialogDescription>Quick search across the Vault</DialogDescription>
        </DialogHeader>
        <QuickSearch
          autoFocus
          query={query}
          onQueryChange={setQuery}
          results={results}
          onOpen={onOpenObject}
          onSubmit={onSubmit}
          empty={debounced.trim() && "No quick matches — Enter for full search."}
        >
          <div className="flex items-center gap-1.5 border-t px-4 py-2.5 text-sm text-muted-foreground">
            <kbd className="rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px]">↑↓</kbd>
            to move
            <kbd className="ml-2 rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px]">Esc</kbd>
            to close
          </div>
        </QuickSearch>
      </DialogContent>
    </Dialog>
  );
}
