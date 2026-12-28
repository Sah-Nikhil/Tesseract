import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Collection } from "@tesseract/shared";
import * as api from "./api";
import { afterYes, isSkipped, liveGroup, nameToSend, nextQuestion, notesCount, splitTicks, type Question } from "./groupCards";
import { invalidateObjectViews, useBoxChoicesQuery, useGroupCardsQuery } from "./queries";
import { toastUndo } from "./undoToast";

const NONE: api.BoxChoice[] = [];
const NO_GROUPS: api.NoteGroup[] = [];
const NO_BOXES: OfferedBox[] = [];
const NOBODY: ReadonlySet<string> = new Set();

export interface OfferedBox {
  box: Collection;
  parts: Collection[];
}

/** An open group card: the group as it was when it opened, and what the user did to it since. */
interface OpenGroup {
  group: api.NoteGroup;
  /** The unticked notes. */
  off: ReadonlySet<string>;
  /** The note last looked at on the board. */
  looked: string | null;
  /** The user did something on it. Until then Enter is no answer. */
  touched: boolean;
}

/**
 * What the organiser asks: first whole groups of notes to check (v0.49), then the loose notes it wasn't
 * sure about, with the boxes each could go into (v0.48, ADR-0067). `moved`: tells the board where a
 * card is filed before the next refetch.
 */
export function useBoxChoices({
  collections,
  boxOf,
  moved,
  forget,
  positionOf,
  putBack,
  makeBox,
  show,
}: {
  collections: ReadonlyMap<string, Collection>;
  boxOf: ReadonlyMap<string, string | null>;
  moved: (id: string, box: string | null) => void;
  /** Take back what `moved` said: the database knows. */
  forget: (ids: readonly string[]) => void;
  positionOf: (id: string) => { x: number; y: number } | null;
  putBack: (id: string, at: { x: number; y: number }) => void;
  makeBox: (name: string, near: { x: number; y: number } | null) => Promise<Collection>;
  /** Bring what is asked about into view; `null` closes the panel. `clicked`: the card on the board that asked for it. */
  show: (q: Question | null, clicked: string | null) => void;
}) {
  const qc = useQueryClient();
  const stored = useBoxChoicesQuery().data ?? NONE;
  const storedGroups = useGroupCardsQuery().data ?? NO_GROUPS;
  /** Going through the questions one after another, begun at the pill. */
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<OpenGroup | null>(null);
  /** The notes of the groups passed over in this run. */
  const [skipped, setSkipped] = useState(NOBODY);
  /** Counts the runs, so that an answer still on its way doesn't open a card after the user closed it. */
  const run = useRef(0);
  const now = useRef({ boxOf, collections });
  now.current = { boxOf, collections };

  const waiting = useMemo(() => stored.filter((c) => boxOf.has(c.objectId) && !boxOf.get(c.objectId)), [stored, boxOf]);
  const groups = useMemo(() => storedGroups.flatMap((g) => liveGroup(g, boxOf, collections) ?? []), [storedGroups, boxOf, collections]);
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
  // While an answer is on its way its notes leave the board: the card stays as it was until the next.
  const shown = useRef<api.NoteGroup | null>(null);
  const card = useMemo(() => {
    if (!open) return null;
    const group = !busy ? liveGroup(open.group, boxOf, collections) : shown.current?.id === open.group.id ? shown.current : open.group;
    shown.current = group;
    return group && { ...open, group };
  }, [open, busy, boxOf, collections]);

  const stop = useCallback(() => {
    run.current++;
    setRunning(false);
    setOpen(null);
    setSkipped(NOBODY);
  }, []);

  const ask = (q: Question | null, clicked: string | null = null) => {
    if (!q) stop();
    else setOpen(q.kind === "group" ? { group: q.group, off: NOBODY, looked: clicked, touched: false } : null);
    show(q, clicked);
  };

  /** The boxes know the last answer now, so what comes next is asked for again. */
  const goOn = async (passed: ReadonlySet<string>, answered?: string) => {
    const mine = run.current;
    const fresh = <T>(key: string, queryFn: () => Promise<T>) => qc.fetchQuery({ queryKey: [key], queryFn, staleTime: 0 });
    const live = (await fresh("groupCards", api.groupCards)).flatMap((g) => liveGroup(g, now.current.boxOf, now.current.collections) ?? []);
    const group = nextQuestion(live, [], passed);
    const next = group ?? nextQuestion([], await fresh("boxChoices", api.boxChoices), passed, answered);
    if (mine === run.current) ask(next);
  };
  const next = async (passed: ReadonlySet<string>, answered?: string) => {
    const mine = run.current;
    setBusy(true);
    try {
      await goOn(passed, answered);
    } catch (e) {
      toast.error(`Couldn’t get the next one: ${String(e)}`);
      if (mine === run.current) ask(null);
    } finally {
      setBusy(false);
    }
  };

  const answer = async (act: () => Promise<{ said: string; undo: () => Promise<void> }>, id?: string) => {
    if (busy) return;
    const mine = run.current;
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
    } catch (e) {
      toast.error(`Couldn’t ${id ? "file it" : "save that"}: ${String(e)}`);
      setBusy(false);
      return;
    } finally {
      invalidateObjectViews(qc);
    }
    if (mine !== run.current) setBusy(false);
    else if (running) await next(skipped, id);
    else {
      ask(null);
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

  /** A group answer moved these. Rust may leave one where it is when it takes the answer back, so then the database is asked. */
  const undoGroup = (undo: api.GroupUndo, to: [string, string | null][]) => {
    for (const [id, box] of to) moved(id, box);
    return async () => {
      await api.undoGroupAnswer(undo);
      forget(to.map(([id]) => id));
    };
  };

  /** Yes. `into`: an existing box instead of the group's own. */
  const belong = (typed: string, into?: { id: string; name: string }) => {
    if (!card) return;
    const { group, off } = card;
    const ticks = splitTicks(group, off);
    if (ticks.noteIds.length === 0) return;
    void answer(async () => {
      const name = into ? null : nameToSend(group, typed);
      const { collectionId, undo } = await api.answerGroup({ boxId: group.boxId, ...ticks, into: into?.id ?? null, name });
      return {
        said: `Filed ${notesCount(ticks.noteIds.length)} in ${into?.name ?? name ?? group.name}`,
        undo: undoGroup(undo, afterYes(ticks, collectionId, boxOf, collections)),
      };
    });
  };

  const refuse = () => {
    if (!card) return;
    const { boxId, notes } = card.group;
    const ids = notes.map((n) => n.objectId);
    void answer(async () => {
      const { undo } = await api.refuseGroup(boxId, ids);
      return { said: "Not a group", undo: undoGroup(undo, ids.map((id) => [id, null])) };
    });
  };

  const skip = () => {
    if (busy || !open) return;
    if (!running) return ask(null);
    const passed = new Set([...skipped, ...open.group.notes.map((n) => n.objectId)]);
    setSkipped(passed);
    if (!card) setOpen(null);
    void next(passed);
  };

  // The board changed under the open card until nothing on it is left to ask.
  const gone = open !== null && card === null;
  const skipRef = useRef(skip);
  skipRef.current = skip;
  useEffect(() => {
    if (gone) skipRef.current();
  }, [gone]);

  return {
    waiting,
    groups,
    running,
    busy,
    boxesFor,
    card,
    /** The groups still to come in this run, this one with them. */
    groupsLeft: groups.filter((g) => !isSkipped(g, skipped)).length,
    start: () => {
      const first = nextQuestion(groups, waiting, NOBODY);
      if (!first) return;
      run.current++;
      setSkipped(NOBODY);
      setRunning(true);
      ask(first);
    },
    /** Only this group, from the mark on its box or from one of its loose cards. */
    check: (group: api.NoteGroup, clicked?: string) => {
      stop();
      ask({ kind: "group", group }, clicked);
    },
    /** The waiting group a loose card is in. A card in a box has the box's mark instead. */
    groupOf: (id: string) => (boxOf.get(id) ? undefined : groups.find((g) => g.notes.some((n) => n.objectId === id))),
    stop,
    file: (id: string, box: string, name: string) => answer(async () => ({ undo: await put(id, box), said: `Filed in ${name}` }), id),
    fileInNew: (id: string, name: string) =>
      answer(async () => {
        const box = await makeBox(name, positionOf(id));
        const undo = await put(id, box.id);
        return {
          said: `Filed in ${name}`,
          undo: async () => {
            await undo();
            await api.deleteCollection(box.id, false);
          },
        };
      }, id),
    leave: (id: string) =>
      answer(async () => {
        await api.leaveLoose(id, true);
        return { said: "Left loose", undo: () => api.leaveLoose(id, false) };
      }, id),
    tick: (ids: readonly string[], on: boolean) =>
      setOpen((o) => {
        if (!o) return o;
        const off = new Set(o.off);
        for (const id of ids) if (on) off.delete(id); else off.add(id);
        return { ...o, off, touched: true };
      }),
    look: (id: string) => setOpen((o) => o && { ...o, looked: id, touched: true }),
    touch: () => setOpen((o) => (o && !o.touched ? { ...o, touched: true } : o)),
    belong,
    refuse,
    skip,
  };
}
