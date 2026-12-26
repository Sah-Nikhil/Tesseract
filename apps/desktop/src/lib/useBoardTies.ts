import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Collection, InboxTie } from "@tesseract/shared";
import type { SurfaceLayout } from "../components/CanvasSurface";
import * as api from "./api";
import { invalidateTies, setInboxTies, useInboxTies } from "./queries";
import { useShowTies } from "./showTies";
import {
  MAX_LINES,
  alsoOf,
  chain,
  foundIn,
  litBy,
  pendingIn,
  placeOf,
  tiesOnBoard,
  touchesOf,
  type Picked,
} from "./ties";
import { dropUndo, pushUndo, type UndoEntry } from "./undo";

const NO_TIES: InboxTie[] = [];
const count = (n: number) => (n === 1 ? "1 tie" : `${n} ties`);

/** v0.44: the Inbox's ties, what is picked, and the answers to them. `boxOf`: the box a card is filed in. */
export function useBoardTies(collections: ReadonlyMap<string, Collection>, boxOf: ReadonlyMap<string, string | null>) {
  const qc = useQueryClient();
  const shown = useShowTies();
  const stored = useInboxTies(true).data ?? NO_TIES;
  const [layout, setLayout] = useState<SurfaceLayout | null>(null);
  const [asked, setAsked] = useState<Picked | null>(null);

  const place = useMemo(
    () =>
      placeOf(
        (layout?.boxes ?? []).map((b) => ({ ...b, name: collections.get(b.id)?.name ?? "" })),
        [...(layout?.cards ?? [])].map(([id, r]) => ({ id, box: boxOf.get(id) ?? null, ...r })),
      ),
    [layout, collections, boxOf],
  );
  const ties = useMemo(() => tiesOnBoard(stored, place), [stored, place]);
  // What was picked can be trashed, or its box deleted, while it is picked.
  const picked = shown && asked && (asked.kind === "card" ? place.cards : place.boxes).has(asked.id) ? asked : null;
  const touches = useMemo(() => (picked ? touchesOf(ties, place, picked) : []), [ties, place, picked]);
  const lit = useMemo(() => (picked ? litBy(place, picked, touches.slice(0, MAX_LINES)) : null), [place, picked, touches]);
  const also = useMemo(() => (shown ? alsoOf(ties, place) : new Map<string, never>()), [shown, ties, place]);

  /** The line under a box's name while something is picked: why it is bright. */
  const why = useMemo(() => {
    const m = new Map<string, string>();
    if (!picked) return m;
    const say = (box: string | null, text: string) => chain(place, box).forEach((b) => m.has(b) || m.set(b, text));
    if (picked.kind === "card") say(place.cards.get(picked.id)?.box ?? null, "it is here");
    for (const t of touches.slice(0, MAX_LINES)) say(t.box, picked.kind === "card" ? (t.ties[0].reason ?? t.kinds[0]) : t.kinds.join(", "));
    if (picked.kind === "box") for (const b of chain(place, picked.id)) m.delete(b);
    return m;
  }, [place, picked, touches]);

  /** A click. On something with no ties it only puts the last pick away. `anyway`: the panel's own
   *  steps, which show a box even when it is tied to nothing. */
  const pick = useCallback(
    (p: Picked | null, anyway = false) => setAsked(p && (anyway || touchesOf(ties, place, p).length > 0) ? p : null),
    [ties, place],
  );

  const answer = useCallback(
    async (these: InboxTie[], approve: boolean) => {
      if (these.length === 0) return;
      const ids = new Set(these.map((t) => t.id));
      await setInboxTies(qc, (all) =>
        approve ? all.map((t) => (ids.has(t.id) ? { ...t, status: "approved" } : t)) : all.filter((t) => !ids.has(t.id)),
      );
      let done: api.TieUndo;
      try {
        done = await (approve ? api.approveTies : api.removeTies)([...ids]);
      } catch (e) {
        toast.error(`Couldn’t ${approve ? "approve" : "remove"} ${count(these.length)}: ${String(e)}`);
        invalidateTies(qc);
        return;
      }
      invalidateTies(qc);
      if (done.count === 0) return; // answered on the phone or in Insights meanwhile
      const entry: UndoEntry = {
        route: "board",
        label: `${approve ? "Approve" : "Remove"} ${count(done.count)}`,
        undo: async () => {
          await api.restoreTies(done);
          invalidateTies(qc);
        },
      };
      pushUndo(entry);
      toast(`${approve ? "Approved" : "Removed"} ${count(done.count)}`, {
        action: {
          label: "Undo",
          onClick: () => {
            if (!dropUndo(entry)) return;
            void Promise.resolve(entry.undo()).catch((e) => toast.error(`Couldn’t undo: ${String(e)}`));
          },
        },
      });
    },
    [qc],
  );
  const approve = useCallback((these: InboxTie[]) => void answer(pendingIn(these), true), [answer]);
  const remove = useCallback((these: InboxTie[]) => void answer(foundIn(these), false), [answer]);

  return { shown, ties, place, picked, touches, lit, also, why, pick, approve, remove, onLayout: setLayout };
}
export type BoardTies = ReturnType<typeof useBoardTies>;
