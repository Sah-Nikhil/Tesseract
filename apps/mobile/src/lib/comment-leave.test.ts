import { commentLeaveAction } from './comment-leave';

// v0.37.1 (device run F4, 2026-12-16): Back while typing a bookmark comment lost it. Leaving with
// a changed comment now asks "Save this comment?"; an unchanged one leaves at once.
describe('v0_37_1 leaving a bookmark with a comment being typed', () => {
  test('v0_37_1 a changed comment asks before leaving', () => {
    expect(commentLeaveAction('gateoffcomment1620', null)).toBe('ask');
    expect(commentLeaveAction('blurcomment1622X2', 'blurcomment1622')).toBe('ask');
    // Clearing a saved comment is a change too.
    expect(commentLeaveAction('', 'blurcomment1622')).toBe('ask');
  });

  test('v0_37_1 an unchanged comment leaves without a question', () => {
    expect(commentLeaveAction(null, null)).toBe('leave');
    expect(commentLeaveAction(null, 'blurcomment1622')).toBe('leave');
    expect(commentLeaveAction('blurcomment1622', 'blurcomment1622')).toBe('leave');
    // Typed and deleted again: an empty box and no comment are the same.
    expect(commentLeaveAction('', null)).toBe('leave');
  });
});
