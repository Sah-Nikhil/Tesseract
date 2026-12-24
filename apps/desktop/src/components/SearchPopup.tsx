import { useEffect, useState } from "react";
import type { TesseractObject } from "@tesseract/shared";
import { useCollections, useQuickSearch } from "../lib/queries";
import { matchCollections } from "../lib/search";
import { useReturnFocus } from "../lib/useReturnFocus";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { QuickSearch } from "./QuickSearch";

// D11: Ctrl+K / rail icon entry point. Live dropdown = quick_search (FTS-only,
// D10) — the "Search for…" item (always first ⇒ Enter) hands off to the
// dedicated Search screen for the full hybrid pass.
//
// v0.42.1: the app's one search. On the Graph a result is shown there instead of opened
// (`inGraph`), which replaced the Graph's own names-only finder.
export default function SearchPopup({
  onClose,
  onOpenObject,
  onOpenCollection,
  onSubmit,
  inGraph,
}: {
  onClose: () => void;
  onOpenObject: (o: TesseractObject) => void;
  onOpenCollection: (id: string) => void;
  onSubmit: (query: string) => void;
  /** The Graph is the live screen: picking a result moves to its point. */
  inGraph: boolean;
}) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query), 150);
    return () => window.clearTimeout(t);
  }, [query]);

  const quickQ = useQuickSearch(debounced, 6);
  const results = quickQ.data ?? [];
  const collectionsQ = useCollections();
  const collections = matchCollections(collectionsQ.data ?? [], debounced);
  const { leaving, onCloseAutoFocus } = useReturnFocus();
  const pick = (run: () => void) => {
    leaving.current = !inGraph;
    run();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="top-[10vh] translate-y-0 overflow-hidden p-0"
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Search</DialogTitle>
          <DialogDescription>Quick search across the Vault</DialogDescription>
        </DialogHeader>
        <QuickSearch
          autoFocus
          query={query}
          onQueryChange={setQuery}
          collections={collections}
          onOpenCollection={(id) => pick(() => onOpenCollection(id))}
          results={results}
          onOpen={(o) => pick(() => onOpenObject(o))}
          onSubmit={(words) => {
            leaving.current = true;
            onSubmit(words);
          }}
          empty={debounced.trim() && "No quick matches — Enter for full search."}
        >
          <div className="flex items-center gap-1.5 border-t px-4 py-2.5 text-sm text-muted-foreground">
            <kbd className="rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px]">↑↓</kbd>
            to move
            <kbd className="ml-2 rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px]">Esc</kbd>
            to close
            {inGraph && <span className="ml-auto truncate">Results show in the Graph</span>}
          </div>
        </QuickSearch>
      </DialogContent>
    </Dialog>
  );
}
