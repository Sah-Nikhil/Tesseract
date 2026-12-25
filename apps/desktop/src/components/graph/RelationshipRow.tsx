import { ArrowDownLeft, ArrowUpRight, X } from "lucide-react";
import { toast } from "sonner";
import * as api from "../../lib/api";
import { confirmAction } from "../../lib/confirm";
import { objectKey, type GraphIndex, type GraphLink } from "../../lib/graphIndex";
import { bodyWikilinkTargets } from "../../lib/linkDrain";
import { useDeleteRelationship } from "../../lib/queries";
import { relationshipLabel } from "../../lib/relationships";
import { cn } from "../../lib/utils";
import TypeIcon from "../TypeIcon";

/** Does the source Note still hold a `[[link]]` to the target? If it does, removing the last
 *  hand-made Relationship only lasts until that Note's links are next read. */
async function chipSurvives(link: GraphLink, index: GraphIndex): Promise<boolean> {
  if (index.objects.get(link.fromObjectId)?.type !== "note") return false;
  if (index.outgoing(link.fromObjectId).some((r) => r.id !== link.id && r.toObjectId === link.toObjectId)) return false;
  return bodyWikilinkTargets(await api.getObject(link.fromObjectId)).includes(link.toObjectId);
}

/** One stored Relationship, seen from the selected Object. */
export default function RelationshipRow({
  link,
  direction,
  index,
  hovered,
  onSelect,
  onHover,
  onOpen,
  onRemoved,
}: {
  link: GraphLink;
  direction: "out" | "in";
  index: GraphIndex;
  hovered: string | null;
  onSelect: (key: string) => void;
  onHover: (key: string | null) => void;
  onOpen: (key: string) => void;
  /** This row is about to go, and the focus with it. */
  onRemoved: () => void;
}) {
  const remove = useDeleteRelationship(link.fromObjectId);
  const from = index.objects.get(link.fromObjectId);
  const to = index.objects.get(link.toObjectId);
  const peer = direction === "out" ? to : from;
  if (!peer || !from || !to) return null;
  const key = objectKey(peer.id);
  const type = relationshipLabel(link.type);
  // Written by a `[[link]]` in the Note's text, and removed when that link goes.
  const fromText = link.origin === "manual_wikilink";

  const askThenRemove = async () => {
    if (fromText) {
      const open = await confirmAction({
        title: "This link is in the Note’s text",
        description: `Delete the link to “${to.label}” inside “${from.label}”, and this Relationship goes with it.`,
        okLabel: "Open source Note",
      });
      if (open) onOpen(objectKey(from.id));
      return;
    }
    let comesBack = false;
    try {
      comesBack = await chipSurvives(link, index);
    } catch {
      // Only the warning depends on this read; the removal below reports its own failure.
    }
    const sure = await confirmAction({
      title: "Remove this Relationship?",
      description:
        `“${from.label}” ${type.toLowerCase()} “${to.label}”. Both Objects stay where they are.` +
        (comesBack ? " The Note’s text also links there, so a “Related to” link will come back." : ""),
      okLabel: "Remove",
    });
    if (!sure) return;
    remove.mutate(link.id, {
      onSuccess: () => {
        toast("Relationship removed");
        onRemoved();
      },
      onError: (e) => toast.error(`Couldn’t remove it: ${String(e)}`),
    });
  };

  const Arrow = direction === "out" ? ArrowUpRight : ArrowDownLeft;
  return (
    <li
      onPointerEnter={() => onHover(key)}
      onPointerLeave={() => onHover(null)}
      className={cn(
        "group/row -mx-2 flex items-center gap-2 rounded-lg px-2 transition-colors duration-100",
        hovered === key ? "bg-accent" : "hover:bg-accent",
      )}
    >
      <button
        type="button"
        data-graph-key={key}
        onClick={() => onSelect(key)}
        onFocus={() => onHover(key)}
        onBlur={() => onHover(null)}
        aria-label={direction === "out" ? `${type} ${peer.label}` : `${peer.label}, ${type.toLowerCase()} this`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-1.5 text-left"
      >
        <span
          className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
          title={direction === "out" ? "Outgoing" : "Incoming (backlink)"}
        >
          <Arrow size={12} />
        </span>
        <span className="min-w-0 flex-1">
          <span title={peer.label} className="block truncate text-sm font-medium">{peer.label}</span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <TypeIcon type={peer.type} size={11} />
            {direction === "out" ? type : `${type} this`}
            {fromText && " · in the text"}
            {link.origin === "ai_insight" && " · from an Insight"}
          </span>
        </span>
      </button>
      <button
        type="button"
        disabled={remove.isPending}
        onClick={() => void askThenRemove()}
        title={fromText ? "Where this link comes from" : "Remove Relationship"}
        aria-label={fromText ? `Where the link to ${peer.label} comes from` : `Remove Relationship with ${peer.label}`}
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100"
      >
        <X size={12} />
      </button>
    </li>
  );
}
