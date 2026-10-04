/**
 * v0.31.23 — Settings → AI models → Rebuild AI tags: choose what to re-tag.
 *
 * Four scopes, decided by the user (plan `v0.31.23-retag-what-you-choose.md`):
 * Everything, Created in the last N days, The last N changed (by `modified_at`, the
 * content clock), One Collection. Before you start it says how many Objects that is and
 * about how long it takes, from the last run's own timing once there is one.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import * as api from "@/lib/api";
import { useCollections, useStartRetag } from "@/lib/queries";
import { previewLine, startFailedMessage, startedMessage } from "@/lib/retagRun";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Kind = "everything" | "createdWithinDays" | "lastChanged" | "collection";

/** A whole number of at least 1, or null. */
function positive(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function RetagDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [kind, setKind] = useState<Kind>("everything");
  const [days, setDays] = useState("7");
  const [count, setCount] = useState("50");
  const [collectionId, setCollectionId] = useState("");
  const collections = useCollections();
  const start = useStartRetag();

  const scope: api.RetagScope | null = useMemo(() => {
    if (kind === "everything") return { kind };
    if (kind === "createdWithinDays") {
      const d = positive(days);
      return d === null ? null : { kind, days: d };
    }
    if (kind === "lastChanged") {
      const c = positive(count);
      return c === null ? null : { kind, count: c };
    }
    return collectionId ? { kind, collectionId } : null;
  }, [kind, days, count, collectionId]);

  const preview = useQuery({
    queryKey: ["retagPreview", scope],
    queryFn: () => api.retagPreview(scope!),
    enabled: open && scope !== null,
  });

  const line =
    scope === null
      ? kind === "collection"
        ? "Pick a Collection"
        : "Enter a number"
      : preview.data
        ? previewLine(preview.data.objects, preview.data.secondsPerObject)
        : "Counting…";

  const onStart = async () => {
    if (!scope) return;
    try {
      toast(startedMessage(await start.mutateAsync(scope)));
      onOpenChange(false);
    } catch (e) {
      toast.error(startFailedMessage(e));
    }
  };

  const sorted = [...(collections.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Rebuild AI tags</DialogTitle>
          <DialogDescription>
            Redoes the tags Tesseract added, in the background. Your own and imported tags stay, and
            pinned Objects aren't touched.
          </DialogDescription>
        </DialogHeader>

        <RadioGroup value={kind} onValueChange={(v) => setKind(v as Kind)} aria-label="What to re-tag" className="gap-2.5 py-1">
          <label className="flex h-8 items-center gap-2.5 text-[13px]">
            <RadioGroupItem value="everything" aria-label="Everything" />
            Everything
          </label>
          <label className="flex h-8 items-center gap-2.5 text-[13px]">
            <RadioGroupItem value="createdWithinDays" aria-label="Created in the last N days" />
            Created in the last
            <Input
              type="number"
              min={1}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              onFocus={() => setKind("createdWithinDays")}
              aria-label="Days"
              className="h-7 w-16 text-[13px]"
            />
            days
          </label>
          <label className="flex h-8 items-center gap-2.5 text-[13px]">
            <RadioGroupItem value="lastChanged" aria-label="The last N changed" />
            The last
            <Input
              type="number"
              min={1}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              onFocus={() => setKind("lastChanged")}
              aria-label="How many"
              className="h-7 w-16 text-[13px]"
            />
            changed
          </label>
          <label className="flex h-8 items-center gap-2.5 text-[13px]">
            <RadioGroupItem value="collection" aria-label="One Collection" />
            One Collection
            <Select
              value={collectionId}
              onValueChange={(v) => {
                setCollectionId(v);
                setKind("collection");
              }}
            >
              <SelectTrigger size="sm" aria-label="Collection" className="w-44">
                <SelectValue placeholder="Choose…" />
              </SelectTrigger>
              <SelectContent>
                {sorted.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </RadioGroup>

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-[12px] text-muted-foreground tabular-nums" aria-live="polite" data-testid="retag-estimate">
            {line}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void onStart()}
              disabled={!scope || !preview.data || preview.data.objects === 0 || start.isPending}
            >
              {start.isPending && <Loader2 className="animate-spin" />}
              Start
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
