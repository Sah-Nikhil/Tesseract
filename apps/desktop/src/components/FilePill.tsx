import { FolderInput } from "lucide-react";
import { waitingLabel } from "../lib/groupCards";

/** What waits for the user: groups of notes to check (v0.49) and loose notes that need a box (v0.48,
 *  ADR-0067). Quiet at none, like the background work pill beside it. */
export function FilePill({ groups, waiting, onStart }: { groups: number; waiting: number; onStart: () => void }) {
  const label = waitingLabel(groups, waiting);
  if (!label) return null;
  const title = groups === 0 ? "Go through the loose notes and choose a box for each" : waiting === 0 ? "Go through the groups and check each" : "Check each group, then choose a box for each loose note";
  return (
    <button className="board-pill" title={title} aria-label={label} onClick={onStart}>
      <FolderInput size={16} strokeWidth={1.9} />
      <span className="board-pill-label">{label}</span>
    </button>
  );
}
