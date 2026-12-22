import type { TesseractObject } from '@tesseract/shared';

import { createNoteDrafts } from './note-drafts';
import { loadHistoryAfterPush } from './note-history';
import { createNoteWriteGate, storePulledRow } from './note-session';
import { pushOneNote, type PushOneDeps } from './push-one';
import { pushPendingRows, type PushLoopDeps } from './push-loop';
import { refusalStillShows, type PushRefusal } from './push-refusal';
import { takeDesktopRow } from './take-desktop-row';

// v0.35 round 12: the full sync's push step read a 200 as delivery. The desktop's
// `POST /objects` answers 200 with its own newer row when its last-writer-wins `WHERE`
// refused the push, so a background sync cleared `needs_push` on an edit the desktop never
// took, and the next pull wrote the desktop's row over the phone's text.
//
// The two sides below keep only the rules these flows depend on, each named after the code
// it stands for. The SQL guards they assume (clear, refusal record, take) run against the
// phone's real schema in `scripts/lib/push-refusal-sql.test.ts`.

interface Row {
  id: string;
  type: string;
  title: string | null;
  content: string | null;
  modifiedAt: number;
}

interface PhoneRow extends Row {
  needsPush: boolean;
}

class Phone {
  rows = new Map<string, PhoneRow>();
  refusals = new Map<string, PushRefusal>();
  copies: { id: string; title: string | null; content: string | null }[] = [];

  constructor(rows: PhoneRow[]) {
    for (const r of rows) this.rows.set(r.id, { ...r });
  }

  row(id: string): PhoneRow {
    const r = this.rows.get(id);
    if (!r) throw new Error(`no row ${id}`);
    return r;
  }

  /** `listPendingPush`: a snapshot, read once per run. */
  pending(): PhoneRow[] {
    return [...this.rows.values()].filter((r) => r.needsPush).map((r) => ({ ...r }));
  }

  /** A local edit (`patchLocalObject`): the phone's clock, `needs_push = 1`. */
  edit(id: string, content: string, at: number): void {
    Object.assign(this.row(id), { content, modifiedAt: at, needsPush: true });
  }

  /** `clearNeedsPush`: `CLEAR_OBJECT_PUSH_SQL` names the revision; the refusal goes too. */
  clear(id: string, modifiedAt: number): void {
    const r = this.rows.get(id);
    if (r && r.modifiedAt === modifiedAt) r.needsPush = false;
    this.refusals.delete(id);
  }

  /** `recordPushRefusal`: `PUT_PUSH_REFUSAL_SQL` writes only while the refused revision is pending. */
  record(id: string, sentModifiedAt: number, desktopModifiedAt: number): void {
    const r = this.rows.get(id);
    if (r && r.needsPush && r.modifiedAt === sentModifiedAt) {
      this.refusals.set(id, { sentModifiedAt, desktopModifiedAt, at: 0 });
    }
  }

  /** `getPushRefusal`: nothing unless the note is still pending. */
  refusal(id: string): PushRefusal | null {
    return this.rows.get(id)?.needsPush ? (this.refusals.get(id) ?? null) : null;
  }

  /** The pull's `upsertFromServer`: a pending row is never written over. */
  pull(obj: Row): void {
    if (this.rows.get(obj.id)?.needsPush) return;
    this.rows.set(obj.id, { ...obj, needsPush: false });
  }

  /** `takeRefusedRow`: only while the refused revision is still pending. */
  takeRefused(obj: Row, sentModifiedAt: number): boolean {
    const r = this.rows.get(obj.id);
    if (!r || !r.needsPush || r.modifiedAt !== sentModifiedAt) return false;
    this.rows.set(obj.id, { ...obj, needsPush: false });
    return true;
  }

  /** `applyDesktopRowOverPending`: the phone's differing parts are copied in the same step. */
  takeOver(obj: Row): void {
    const r = this.rows.get(obj.id);
    if (r && (r.title !== obj.title || r.content !== obj.content)) {
      this.copies.push({ id: obj.id, title: r.title, content: r.content });
    }
    this.rows.set(obj.id, { ...obj, needsPush: false });
    this.refusals.delete(obj.id);
  }
}

class Desktop {
  rows = new Map<string, Row>();
  posts = 0;

  constructor(rows: Row[]) {
    for (const r of rows) this.rows.set(r.id, { ...r });
  }

  /** `upsert_object_core`: `WHERE excluded.modified_at >= objects.modified_at`, then the
   *  row it keeps comes back with a 200 either way. */
  post(sent: Row): Row {
    this.posts += 1;
    const cur = this.rows.get(sent.id);
    if (!cur || sent.modifiedAt >= cur.modifiedAt) {
      this.rows.set(sent.id, { id: sent.id, type: sent.type, title: sent.title, content: sent.content, modifiedAt: sent.modifiedAt });
    }
    return { ...this.rows.get(sent.id)! };
  }

  edit(id: string, content: string, at: number): void {
    Object.assign(this.rows.get(id)!, { content, modifiedAt: at });
  }
}

class Unreachable extends Error {}
class Conflict extends Error {
  constructor(public current: TesseractObject) {
    super('409');
  }
}

const asObject = (r: Row) => r as unknown as TesseractObject;

function syncDeps(phone: Phone, desktop: Desktop, duringSend?: (row: PhoneRow) => void): PushLoopDeps<PhoneRow> {
  return {
    send: (row) => {
      duringSend?.(row);
      return Promise.resolve(desktop.post(row));
    },
    conflictOf: (e) => (e instanceof Conflict ? e.current : null),
    isUnreachable: (e) => e instanceof Unreachable,
    delivered: (row) => Promise.resolve(phone.clear(row.id, row.modifiedAt)),
    keepRefused: (row, current) => Promise.resolve(phone.record(row.id, row.modifiedAt, current.modifiedAt)),
  };
}

/** One sync run's push step, step 3b and pull, as `runSyncInner` wires them. */
async function runSync(phone: Phone, desktop: Desktop, duringSend?: (row: PhoneRow) => void) {
  const step = await pushPendingRows(phone.pending(), syncDeps(phone, desktop, duringSend));
  for (const { row, current } of step.takeDesktop) phone.takeRefused(current as unknown as Row, row.modifiedAt);
  const gate = createNoteWriteGate();
  for (const row of desktop.rows.values()) {
    await storePulledRow(gate, gate.pullStamp(), row.id, () => {
      phone.pull(row);
      return Promise.resolve(false);
    });
  }
  return step;
}

function pushOneDeps(phone: Phone, desktop: Desktop, id: string): PushOneDeps<PhoneRow> {
  return {
    loadPending: () => Promise.resolve(phone.pending().find((r) => r.id === id) ?? null),
    send: (row) => Promise.resolve(desktop.post(row)),
    clear: (row) => Promise.resolve(phone.clear(row.id, row.modifiedAt)),
    conflictOf: (e) => (e instanceof Conflict ? e.current : null),
    isUnreachable: (e) => e instanceof Unreachable,
    recordRefusal: (row, current) => Promise.resolve(phone.record(row.id, row.modifiedAt, current.modifiedAt)),
  };
}

const PHONE_NOTE: PhoneRow = { id: 'n1', type: 'note', title: 'Plan', content: 'phone edit', modifiedAt: 100, needsPush: true };
const DESKTOP_NOTE: Row = { id: 'n1', type: 'note', title: 'Plan', content: 'desktop edit', modifiedAt: 900 };

describe('v0_35 round 12: a background sync never clears a refused note push', () => {
  it('a refused 200 keeps the phone edit pending, and the next pull does not write over it', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);

    const step = await runSync(phone, desktop);

    expect(step.pushed).toBe(0);
    expect(step.errors).toEqual([]);
    expect(step.keptPending.map((r) => r.id)).toEqual(['n1']);
    // The phone's text survived the pull of the desktop's newer row.
    expect(phone.row('n1')).toEqual(PHONE_NOTE);
    // The note screen is told, so it can point to History.
    expect(phone.refusal('n1')).toEqual({ sentModifiedAt: 100, desktopModifiedAt: 900, at: 0 });
    expect(refusalStillShows(phone.refusal('n1')!, phone.row('n1').modifiedAt)).toBe(true);
    // The desktop kept its own row.
    expect(desktop.rows.get('n1')?.content).toBe('desktop edit');
  });

  it('a 409 is read exactly like a refused 200', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const deps = { ...syncDeps(phone, new Desktop([])), send: () => Promise.reject(new Conflict(asObject(DESKTOP_NOTE))) };
    const step = await pushPendingRows(phone.pending(), deps);
    expect(step.keptPending.map((r) => r.id)).toEqual(['n1']);
    expect(phone.row('n1').needsPush).toBe(true);
    expect(phone.refusal('n1')?.desktopModifiedAt).toBe(900);
  });

  it('every later run sends it again, harmlessly, until it is resolved', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop);
    await runSync(phone, desktop);
    expect(desktop.posts).toBe(2);
    expect(phone.row('n1')).toEqual(PHONE_NOTE);
    expect(desktop.rows.get('n1')?.content).toBe('desktop edit');
  });

  it("is resolved later in History: the desktop's newest row is taken, the phone's text kept", async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop);
    // The desktop edits again; the pull skips it (the note is pending) and moves past it.
    desktop.edit('n1', 'newer desktop edit', 1200);
    await runSync(phone, desktop);
    expect(phone.row('n1').content).toBe('phone edit');

    // Opening History pushes this note alone and finds the conflict.
    const outcome = await loadHistoryAfterPush({
      isCurrent: () => true,
      flush: () => Promise.resolve(true),
      gate: () => Promise.resolve(null),
      localState: () => Promise.resolve({ needsPush: phone.row('n1').needsPush }),
      push: () => pushOneNote(pushOneDeps(phone, desktop, 'n1')),
      fetch: () => Promise.resolve({ ok: true as const, value: [] }),
    });
    expect(outcome).toMatchObject({ ok: false, reason: 'conflict' });
    // The single-note push records the same refusal, with the desktop's newest row.
    expect(phone.refusal('n1')).toEqual({ sentModifiedAt: 100, desktopModifiedAt: 1200, at: 0 });

    // "Take the desktop's version" fetches the desktop's row again inside the hold.
    const gate = createNoteWriteGate();
    const drafts = createNoteDrafts();
    const result = await takeDesktopRow(gate, 'n1', {
      flushOpen: () => Promise.resolve(true),
      whenClosed: () => drafts.whenClosed('n1'),
      fetchLatest: () => pushOneNote(pushOneDeps(phone, desktop, 'n1')),
      applyOverPending: (row) => {
        phone.takeOver(row as unknown as Row);
        return Promise.resolve({ local: row, copied: true });
      },
      seed: () => {},
      forget: () => {},
    });
    expect(result).toEqual({ kind: 'taken', verified: true, copied: true });
    // The newest desktop row, not the one the first refusal carried.
    expect(phone.row('n1')).toMatchObject({ content: 'newer desktop edit', modifiedAt: 1200, needsPush: false });
    expect(phone.copies).toEqual([{ id: 'n1', title: 'Plan', content: 'phone edit' }]);
    expect(phone.refusal('n1')).toBeNull();

    // From here on the note syncs normally again.
    desktop.edit('n1', 'desktop edit after the take', 1500);
    const after = await runSync(phone, desktop);
    expect(after.keptPending).toEqual([]);
    expect(phone.row('n1').content).toBe('desktop edit after the take');
  });

  it('an edit made while the refused push was out is not marked refused, and wins next run', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop, () => phone.edit('n1', 'typed during the push', 1500));
    // The refusal was for revision 100; the row now holds 1500, so nothing is recorded.
    expect(phone.refusal('n1')).toBeNull();
    expect(phone.row('n1')).toMatchObject({ content: 'typed during the push', modifiedAt: 1500, needsPush: true });

    const next = await runSync(phone, desktop);
    expect(next.pushed).toBe(1);
    expect(desktop.rows.get('n1')?.content).toBe('typed during the push');
    expect(phone.row('n1').needsPush).toBe(false);
  });

  it('an edit newer than the desktop row, made after the refusal, ends it on the next push', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop);
    phone.edit('n1', 'second phone edit', 1000);
    // The strip goes as soon as it is typed: the next push will be taken.
    expect(refusalStillShows(phone.refusal('n1')!, phone.row('n1').modifiedAt)).toBe(false);
    await runSync(phone, desktop);
    expect(desktop.rows.get('n1')?.content).toBe('second phone edit');
    expect(phone.refusal('n1')).toBeNull();
    expect(phone.row('n1').needsPush).toBe(false);
  });

  it("an edit still older than the desktop row (this phone's clock behind) stays refused", async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop);
    phone.edit('n1', 'second phone edit', 500);
    await runSync(phone, desktop);
    expect(phone.row('n1')).toMatchObject({ content: 'second phone edit', needsPush: true });
    expect(phone.refusal('n1')).toEqual({ sentModifiedAt: 500, desktopModifiedAt: 900, at: 0 });
    expect(refusalStillShows(phone.refusal('n1')!, 500)).toBe(true);
  });

  it('a desktop row that comes to say the same thing ends the conflict on the next push', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop);
    desktop.edit('n1', 'phone edit', 1200);
    const step = await runSync(phone, desktop);
    expect(step.pushed).toBe(1);
    expect(phone.row('n1').needsPush).toBe(false);
    expect(phone.refusal('n1')).toBeNull();
  });

  it('an accepted push is cleared only for the revision sent; an edit during it goes next run', async () => {
    const phone = new Phone([{ ...PHONE_NOTE, modifiedAt: 1000 }]);
    const desktop = new Desktop([DESKTOP_NOTE]);
    await runSync(phone, desktop, () => phone.edit('n1', 'typed during the push', 1100));
    expect(desktop.rows.get('n1')?.content).toBe('phone edit');
    expect(phone.row('n1')).toMatchObject({ content: 'typed during the push', needsPush: true });
    await runSync(phone, desktop);
    expect(desktop.rows.get('n1')?.content).toBe('typed during the push');
    expect(phone.row('n1').needsPush).toBe(false);
  });
});

describe('v0_35 round 12: other Object types take the desktop row (last-writer-wins)', () => {
  const PHONE_MEMO: PhoneRow = { id: 'm1', type: 'voice_memo', title: 'phone title', content: 'words', modifiedAt: 100, needsPush: true };
  const DESKTOP_MEMO: Row = { id: 'm1', type: 'voice_memo', title: 'desktop title', content: 'words', modifiedAt: 900 };

  it('a refused memo is neither cleared as sent nor kept pending: the desktop row is taken', async () => {
    const phone = new Phone([PHONE_MEMO]);
    const desktop = new Desktop([DESKTOP_MEMO]);
    const keepRefused = jest.fn(() => Promise.resolve());
    const step = await pushPendingRows(phone.pending(), { ...syncDeps(phone, desktop), keepRefused });
    expect(step.pushed).toBe(0);
    expect(step.keptPending).toEqual([]);
    expect(step.takeDesktop.map((t) => t.current.modifiedAt)).toEqual([900]);
    expect(keepRefused).not.toHaveBeenCalled();
    // Not cleared by the push step itself.
    expect(phone.row('m1').needsPush).toBe(true);
    // Step 3b takes it while the refused revision is still there.
    expect(phone.takeRefused(step.takeDesktop[0]!.current as unknown as Row, 100)).toBe(true);
    expect(phone.row('m1')).toMatchObject({ title: 'desktop title', needsPush: false });
  });

  it('a memo edited again before step 3b keeps the newer edit, which goes next run', async () => {
    const phone = new Phone([PHONE_MEMO]);
    const desktop = new Desktop([DESKTOP_MEMO]);
    const step = await pushPendingRows(phone.pending(), syncDeps(phone, desktop));
    phone.edit('m1', 'renamed again', 1500);
    expect(phone.takeRefused(step.takeDesktop[0]!.current as unknown as Row, 100)).toBe(false);
    expect(phone.row('m1')).toMatchObject({ content: 'renamed again', needsPush: true });
  });
});

describe('v0_35 round 12: the push step otherwise behaves as before', () => {
  it('no desktop ends the run at once; nothing is cleared and later rows are not sent', async () => {
    const phone = new Phone([PHONE_NOTE, { ...PHONE_NOTE, id: 'n2' }]);
    const sent: string[] = [];
    const deps = {
      ...syncDeps(phone, new Desktop([])),
      send: (row: PhoneRow) => {
        sent.push(row.id);
        return Promise.reject(new Unreachable('offline'));
      },
    };
    await expect(pushPendingRows(phone.pending(), deps)).rejects.toBeInstanceOf(Unreachable);
    expect(sent).toEqual(['n1']);
    expect(phone.pending().map((r) => r.id)).toEqual(['n1', 'n2']);
  });

  it('another failure is one error line, the row stays pending and the next row still goes', async () => {
    const phone = new Phone([PHONE_NOTE, { ...PHONE_NOTE, id: 'n2', modifiedAt: 2000 }]);
    const desktop = new Desktop([]);
    const deps = {
      ...syncDeps(phone, desktop),
      send: (row: PhoneRow) => (row.id === 'n1' ? Promise.reject(new Error('500')) : Promise.resolve(desktop.post(row))),
    };
    const step = await pushPendingRows(phone.pending(), deps);
    expect(step.errors).toEqual(['push n1: Error: 500']);
    expect(step.pushed).toBe(1);
    expect(phone.row('n1').needsPush).toBe(true);
    expect(phone.row('n2').needsPush).toBe(false);
  });

  it('a clear that fails is an error line, not a pushed row', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const deps = { ...syncDeps(phone, new Desktop([])), delivered: () => Promise.reject(new Error('disk full')) };
    const step = await pushPendingRows(phone.pending(), deps);
    expect(step).toMatchObject({ pushed: 0, delivered: [], errors: ['push n1: Error: disk full'] });
  });

  it('v0_37_2 a superseded run (an unreachable-kind refusal of its ack) ends the loop: nothing more is sent', async () => {
    const phone = new Phone([PHONE_NOTE, { ...PHONE_NOTE, id: 'n2' }]);
    const desktop = new Desktop([]);
    const deps = { ...syncDeps(phone, desktop), delivered: () => Promise.reject(new Unreachable('superseded')) };
    await expect(pushPendingRows(phone.pending(), deps)).rejects.toBeInstanceOf(Unreachable);
    expect(desktop.posts).toBe(1);
    expect(phone.row('n1').needsPush).toBe(true);
    expect(phone.row('n2').needsPush).toBe(true);
  });

  it('v0_37_2 and so does one from its refusal record', async () => {
    const phone = new Phone([PHONE_NOTE, { ...PHONE_NOTE, id: 'n2' }]);
    const desktop = new Desktop([DESKTOP_NOTE, { ...DESKTOP_NOTE, id: 'n2' }]);
    const deps = { ...syncDeps(phone, desktop), keepRefused: () => Promise.reject(new Unreachable('superseded')) };
    await expect(pushPendingRows(phone.pending(), deps)).rejects.toBeInstanceOf(Unreachable);
    expect(desktop.posts).toBe(1);
  });

  it('a refusal record that fails to write leaves the edit pending all the same', async () => {
    const phone = new Phone([PHONE_NOTE]);
    const deps = { ...syncDeps(phone, new Desktop([DESKTOP_NOTE])), keepRefused: () => Promise.reject(new Error('locked')) };
    const step = await pushPendingRows(phone.pending(), deps);
    expect(step.errors).toEqual(['push n1: Error: locked']);
    expect(phone.row('n1')).toEqual(PHONE_NOTE);
  });

  it('marks each row before it is sent', async () => {
    const phone = new Phone([PHONE_NOTE, { ...PHONE_NOTE, id: 'n2' }]);
    const marks: string[] = [];
    await pushPendingRows(phone.pending(), {
      ...syncDeps(phone, new Desktop([])),
      onRow: (n, total) => marks.push(`${n}/${total}`),
    });
    expect(marks).toEqual(['1/2', '2/2']);
  });
});
