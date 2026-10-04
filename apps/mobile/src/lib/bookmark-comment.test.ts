import { commentPushField } from './bookmark-comment';

describe('commentPushField', () => {
  it('v0_31_17 sends a comment the phone has', () => {
    expect(commentPushField('worth a reread', false)).toEqual({ comment: 'worth a reread' });
  });

  it('v0_31_17 sends an explicit clear when the user emptied the box', () => {
    expect(commentPushField(null, true)).toEqual({ comment: '' });
  });

  it('v0_31_17 says nothing about a comment the phone never touched', () => {
    expect(commentPushField(null, false)).toEqual({});
    expect(commentPushField(undefined, false)).toEqual({});
  });
});
