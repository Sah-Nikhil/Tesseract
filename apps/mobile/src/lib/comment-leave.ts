// v0.37.1 (device run F4, 2026-12-16): a bookmark's comment is saved when its box loses focus
// (v0.18.2). Pressing Back while typing left the screen without that blur, and the comment was
// lost. The user's decision: leaving with a changed comment asks first.
//
// Pure, so jest pins the decision; `app/note/[id].tsx` wires it to the screen's `beforeRemove`.

export const COMMENT_LEAVE_TITLE = 'Save this comment?';
export const COMMENT_LEAVE_BODY = 'You changed the comment on this link and haven’t saved it.';
export const COMMENT_SAVE = 'Save';
export const COMMENT_DISCARD = 'Discard';
export const COMMENT_KEEP_EDITING = 'Keep editing';

/**
 * What leaving the bookmark screen does with its comment box.
 * - `draft`: what the box holds, or null when it was never typed in;
 * - `saved`: the comment as last saved (the stored one, or what this screen saved since).
 * An empty box and no comment are the same thing. Unchanged: leave at once. Changed: ask.
 */
export function commentLeaveAction(draft: string | null, saved: string | null): 'leave' | 'ask' {
  if (draft === null) return 'leave';
  return draft.trim() === (saved ?? '').trim() ? 'leave' : 'ask';
}
