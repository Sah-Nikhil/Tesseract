/**
 * v0.31.17: what a push says about a link's comment.
 *
 * Omitting `comment` means "this push says nothing about it", so the desktop keeps
 * whatever it has (v0.18.2's COALESCE rule: an older build, or any row the user didn't
 * touch, can't wipe a comment written on the desktop). An empty string is an explicit
 * clear, which the desktop's `set_bookmark_comment_core` already stores as NULL.
 *
 * Until v0.31.17 a comment cleared on the phone was simply omitted, so the desktop kept
 * its copy and the next pull wrote it back (2026-10-02 phone run). `cleared` is the
 * phone's marker for "the user emptied this box and it hasn't been sent yet": an
 * `object_ext_bookmark` row whose comment is NULL (`setBookmarkComment`).
 */
export function commentPushField(
  comment: string | null | undefined,
  cleared: boolean,
): { comment?: string } {
  if (comment) return { comment };
  if (cleared) return { comment: '' };
  return {};
}
