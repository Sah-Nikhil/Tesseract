import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import * as api from "../../lib/api";
import { resolveKeymap } from "../../lib/shortcuts";
import { Tour } from "./tour/Tour";

/** Settings → About → Take the tour again. The tour shows a sample, so the Vault is not touched. */
export function TourDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(38rem,calc(100vh-3rem))] flex-col gap-4 sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>See how it works</DialogTitle>
          <DialogDescription className="sr-only">A tour of Tesseract with sample contents</DialogDescription>
        </DialogHeader>
        <Parts />
      </DialogContent>
    </Dialog>
  );
}

/** Its own component, so that the tour starts at its first part each time it opens. */
function Parts() {
  const [part, setPart] = useState(0);
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  return <Tour part={part} onPart={setPart} noteShortcut={resolveKeymap(settings.data?.shortcuts)["create.note"]} />;
}
