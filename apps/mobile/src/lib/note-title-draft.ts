// v0.35 (final review F5, reworked for ADR-0055 amendment 2): what a title blur writes.
//
// The title field keeps what the user typed as a draft (in `noteDrafts`, so a failed
// save survives leaving the screen). A phone restore now runs only with the note's
// screen body unmounted, so after a restore the title field mounts fresh with no draft
// and shows the restored title; this rule is what keeps an unchanged focus/blur from
// writing anything.

/**
 * What a blur should write: nothing unless there is a draft that differs from the saved
 * title. An empty field saves as "no title".
 */
export function titleToWrite(
  draft: string | null,
  savedTitle: string | null,
): { write: false } | { write: true; title: string | null } {
  if (draft === null || draft === (savedTitle ?? '')) return { write: false };
  return { write: true, title: draft || null };
}
