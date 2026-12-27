import { FolderInput } from "lucide-react";

/** v0.48 (ADR-0067): how many loose notes are waiting for the user's choice of box. Quiet at none,
 *  like the background work pill beside it. */
export function FilePill({ waiting, onStart }: { waiting: number; onStart: () => void }) {
  if (waiting === 0) return null;
  const label = `${waiting} to file`;
  return (
    <button className="board-pill" title="Go through the loose notes and choose a box for each" aria-label={label} onClick={onStart}>
      <FolderInput size={16} strokeWidth={1.9} />
      <span className="board-pill-label">{label}</span>
    </button>
  );
}
