import { useState } from "react";
import { ArrowDown, X } from "lucide-react";
import { toast } from "sonner";
import type { RelationshipType } from "@tesseract/shared";
import { objectKey, type GraphIndex, type GraphObject } from "../../lib/graphIndex";
import { useCreateRelationship } from "../../lib/queries";
import { RELATIONSHIP_TYPES, relationshipLabel } from "../../lib/relationships";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import TypeIcon from "../TypeIcon";
import GraphFinder from "./GraphFinder";

const endpoint = "flex min-w-0 items-center gap-2 rounded-md bg-muted px-2.5 py-2 text-sm";

/**
 * Makes one Relationship from the selected Object. The source, the type and the target are all
 * on screen before anything is saved, and the graph draws the line only once the Vault has it.
 * The target comes from the search here or from a click on a point (`screens/Graph.tsx`).
 */
export default function LinkCard({
  index,
  source,
  targetId,
  onTarget,
  onHover,
  onClose,
}: {
  index: GraphIndex;
  source: GraphObject;
  targetId: string | null;
  onTarget: (id: string | null) => void;
  onHover: (key: string | null) => void;
  onClose: () => void;
}) {
  const [type, setType] = useState<RelationshipType>("relatedTo");
  const create = useCreateRelationship(source.id);
  const target = targetId ? index.objects.get(targetId) : undefined;
  const existing = target
    ? index.outgoing(source.id).find((r) => r.toObjectId === target.id && r.type === type)
    : undefined;

  const save = () => {
    if (!target || create.isPending) return;
    create.mutate(
      { from: source.id, to: target.id, type, origin: "manual_picker" },
      {
        onSuccess: () => {
          toast(`Linked to “${target.label}”`);
          onClose();
        },
      },
    );
  };

  return (
    <section aria-label="New Relationship" className="flex flex-col gap-2 rounded-xl border bg-background p-3 shadow-sm">
      <div className="flex items-center justify-between">
        <h3 className="m-0 text-base font-medium">New Relationship</h3>
        <Button variant="ghost" size="icon-xs" aria-label="Cancel linking" title="Cancel" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className={endpoint}>
        <TypeIcon type={source.type} size={13} />
        <span className="truncate">{source.label}</span>
      </div>
      <div className="flex items-center gap-2">
        <ArrowDown size={13} className="ml-2.5 shrink-0 text-muted-foreground" aria-hidden />
        <Select
          value={type}
          onValueChange={(v) => {
            setType(v as RelationshipType);
            create.reset();
          }}
        >
          <SelectTrigger size="sm" aria-label="Relationship type" className="flex-1 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RELATIONSHIP_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {relationshipLabel(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {target ? (
        <>
          <div className={endpoint}>
            <TypeIcon type={target.type} size={13} />
            <span className="min-w-0 flex-1 truncate">{target.label}</span>
            <Button
              variant="ghost"
              size="xs"
              className="-my-1 -mr-1 text-muted-foreground"
              disabled={create.isPending}
              onClick={() => {
                create.reset();
                onTarget(null);
              }}
            >
              Change
            </Button>
          </div>
          {existing && (
            <p className="m-0 text-sm text-muted-foreground">These two are already linked this way.</p>
          )}
          {create.isError && (
            <p role="alert" className="m-0 text-sm text-danger-text">
              Couldn’t link them: {String(create.error)}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" autoFocus disabled={create.isPending || !!existing} onClick={save}>
              {create.isPending ? "Linking…" : create.isError ? "Try again" : "Link"}
            </Button>
          </div>
        </>
      ) : (
        <div className="overflow-hidden rounded-md border">
          <GraphFinder
            index={index}
            label="Object to link to"
            placeholder="Find an Object"
            emptyHint="Type a name, or click a point in the graph."
            excludeId={source.id}
            onPick={(key) => onTarget(key === objectKey(source.id) ? null : key.slice("object:".length))}
            onHover={onHover}
            onEscape={onClose}
          />
        </div>
      )}
    </section>
  );
}
