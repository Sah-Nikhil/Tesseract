import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Collection } from "@tesseract/shared";
import * as api from "./api";
import { invalidateObjectViews, useBoxChoicesQuery } from "./queries";
import { toastUndo } from "./undoToast";

const NONE: api.BoxChoice[] = [];
const NO_BOXES: OfferedBox[] = [];

export interface OfferedBox {
  box: Collection;
  parts: Collection[];
}

/**
 * v0.48 (ADR-0067): the loose notes the organiser wasn't sure about, the boxes each could go into,
 * and the user's answer. `moved`: tells the board where a card is filed before the next refetch.
 */
export function useBoxChoices({
  collections,
  boxOf,
  moved,
  positionOf,
  putBack,
  makeBox,
  show,
}: {
  collections: ReadonlyMap<string, Collection>;
  boxOf: ReadonlyMap<string, string | null>;
  moved: (id: string, box: string | null) => void;
  positionOf: (id: string) => { x: number; y: number } | null;
  putBack: (id: string, at: { x: number; y: number }) => void;
  makeBox: (name: string, near: { x: number; y: number } | null) => Promise<Collection>;
  /** Pick this card and bring it into view; `null` closes the panel. */
  show: (id: string | null) => void;
}) {
  const qc = useQueryClient();
  const stored = useBoxChoicesQuery().data ?? NONE;
  /** Going through the loose notes one after another, begun at the pill. */
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);

  const stop = useCallback(() => setRunning(false), []);

  const waiting = useMemo(() => stored.filter((c) => boxOf.has(c.objectId) && !boxOf.get(c.objectId)), [stored, boxOf]);
  const boxesFor = useCallback(
    (id: string): OfferedBox[] =>
      waiting
        .find((c) => c.objectId === id)
        ?.boxes.flatMap((b) => {
          const box = collections.get(b.id);
          return box ? { box, parts: b.parts.flatMap((p) => collections.get(p) ?? []) } : [];
        }) ?? NO_BOXES,
    [waiting, collections],
  );

  const answer = async (id: string, act: () => Promise<{ said: string; undo: () => Promise<void> }>) => {
    if (busy) return;
    setBusy(true);
    try {
      const { said, undo } = await act();
      toastUndo(said, {
        route: "board",
        label: said,
        objectId: id,
        undo: async () => {
          await undo();
          invalidateObjectViews(qc);
        },
      });
      invalidateObjectViews(qc);
      if (!running) return show(null);
      // The boxes know this note now, so what the next one is offered is asked for again.
      const left = await qc.fetchQuery({ queryKey: ["boxChoices"], queryFn: api.boxChoices, staleTime: 0 });
      const next = left.find((c) => c.objectId !== id);
      show(next?.objectId ?? null);
      if (!next) setRunning(false);
    } catch (e) {
      toast.error(`Couldn’t file it: ${String(e)}`);
      invalidateObjectViews(qc);
    } finally {
      setBusy(false);
    }
  };

  const put = async (id: string, box: string) => {
    const from = positionOf(id);
    await api.assignToCollection(id, box);
    moved(id, box);
    return async () => {
      await api.assignToCollection(id, null);
      moved(id, null);
      if (!from) return;
      await api.updateObjectPosition(id, from.x, from.y);
      putBack(id, from);
    };
  };

  return {
    waiting,
    running,
    busy,
    boxesFor,
    start: () => {
      if (waiting.length === 0) return;
      setRunning(true);
      show(waiting[0].objectId);
    },
    stop,
    file: (id: string, box: string, name: string) => answer(id, async () => ({ undo: await put(id, box), said: `Filed in ${name}` })),
    fileInNew: (id: string, name: string) =>
      answer(id, async () => {
        const box = await makeBox(name, positionOf(id));
        const undo = await put(id, box.id);
        return {
          said: `Filed in ${name}`,
          undo: async () => {
            await undo();
            await api.deleteCollection(box.id, false);
          },
        };
      }),
    leave: (id: string) =>
      answer(id, async () => {
        await api.leaveLoose(id, true);
        return { said: "Left loose", undo: () => api.leaveLoose(id, false) };
      }),
  };
}
