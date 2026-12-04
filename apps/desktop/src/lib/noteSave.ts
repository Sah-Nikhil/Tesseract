// v0.35 review: the note editor's save bookkeeping, as a plain class so it has tests.
//
// The editor autosaves 600 ms after the last keystroke and fires and forgets. A restore
// (and anything else that is about to take the editor away) needs more: "is everything
// on screen saved?", with a promise that rejects when the answer is no — so the caller
// can stop while the draft is still in the editor, instead of removing the editor and
// losing what the failed save didn't write.

export class SaveTracker {
  /** Bumped on every edit. */
  private rev = 0;
  /** The highest `rev` a successful save is known to cover. */
  private savedRev = 0;
  /** The save in flight, if any. Saves run one after another. */
  private inflight: Promise<void> | null = null;

  /** Call on every edit. */
  edited(): void {
    this.rev += 1;
  }

  /** Something typed has not been confirmed saved (a save failed, or none ran yet). */
  get dirty(): boolean {
    return this.rev > this.savedRev;
  }

  /** v0.36: the editor's text was replaced by the stored text ("Load phone's version"),
   *  so nothing on screen is unsaved any more. */
  markClean(): void {
    this.savedRev = this.rev;
  }

  /** v0.36 fix round 5: the edit count now, to mark later as saved by something other than
   *  `run` (a leave- or close-time keep of a snapshot taken at this count). */
  get revision(): number {
    return this.rev;
  }

  /** v0.36 fix round 5: edits up to `rev` are saved; anything typed after stays unsaved. */
  markSavedThrough(rev: number): void {
    if (rev > this.savedRev) this.savedRev = Math.min(rev, this.rev);
  }

  /** v0.36 fix round 5 (review: an older queued save overwrote kept typing). Bumped when
   *  something writes the editor's whole text outside the queue (`keep_desktop_typing`);
   *  every save queued before then is stale and is dropped when its turn comes. */
  private generation = 0;

  get currentGeneration(): number {
    return this.generation;
  }

  /** Drop every save queued before now (they skip, failing, when their turn comes). */
  invalidateQueued(): void {
    this.generation += 1;
  }

  /** v0.36: resolves once no save is in flight (a failed one included). */
  async settle(): Promise<void> {
    while (this.inflight) await this.inflight.catch(() => undefined);
  }

  /**
   * Run `save` after any save already in flight. Resolves when it succeeded, rejects
   * with its error otherwise. Only a success marks the edits made before the call as
   * saved; `save` reads the editor when it runs, so it may cover later ones too, and
   * those simply stay "dirty" until the next save — never the other way round.
   */
  run(save: () => Promise<void>): Promise<void> {
    const rev = this.rev;
    const previous = this.inflight ?? Promise.resolve();
    const p = previous
      .catch(() => undefined)
      .then(save)
      .then(() => {
        if (rev > this.savedRev) this.savedRev = rev;
      });
    this.inflight = p;
    void p
      .finally(() => {
        if (this.inflight === p) this.inflight = null;
      })
      .catch(() => undefined);
    return p;
  }

  /**
   * Resolve only once everything edited so far is saved: waits for the save in
   * flight, then saves again if anything is still unconfirmed — after a failed
   * autosave too, when no save is pending any more. Rejects if that save fails, or if
   * edits arrived meanwhile (the caller locks the editor first, so that is a bug).
   *
   * `saveNow` starts a save through `run` and returns its promise (the editor's own
   * `save`); `confirm` does not wrap it in `run` again, which would wait on itself.
   */
  async confirm(saveNow: () => Promise<void>): Promise<void> {
    if (this.inflight) await this.inflight.catch(() => undefined);
    if (this.dirty) await saveNow();
    if (this.dirty) throw new Error("the note changed while it was being saved");
  }
}

/** What `NoteEditor` hands its screen through `controlRef`. */
export interface NoteEditorControl {
  /** The Note this editor shows. A restore checks it is the Note whose version it restores
   *  before it locks or saves anything (v0.35 final review F1). */
  readonly noteId: string;
  /** Resolves when everything on screen is saved; rejects (draft kept) if not. */
  saveNow(): Promise<void>;
  /** Read-only while a restore runs, so nothing typed can be lost in between. */
  setLocked(locked: boolean): void;
}
