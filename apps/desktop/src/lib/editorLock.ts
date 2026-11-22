// v0.36 fix round 7 (review r6, P1-2): who has made an editor read-only.
//
// Two coordinators lock the same editors: a close (`lib/closeFlush.ts`) and a version
// restore (`lib/noteRestore.ts`). With a plain on/off switch, the close's "unlock" made an
// editor editable again while a restore was still waiting for its save, and typing from
// then on was lost when the restore took the editor away. Each lock is now held by an
// owner token; the editor is editable only when nobody holds one.

export class EditorLock {
  private readonly owners = new Set<symbol>();

  /** `apply(editable)` runs when the editor goes from editable to locked, or back. */
  constructor(private readonly apply: (editable: boolean) => void) {}

  get locked(): boolean {
    return this.owners.size > 0;
  }

  acquire(owner: symbol): void {
    const was = this.locked;
    this.owners.add(owner);
    if (!was) this.apply(false);
  }

  release(owner: symbol): void {
    if (!this.owners.delete(owner)) return;
    if (!this.locked) this.apply(true);
  }

  holds(owner: symbol): boolean {
    return this.owners.has(owner);
  }
}
