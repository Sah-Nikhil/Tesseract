import { refusalKeepsPhoneEdit } from './push-loop';
import { encodePushRefusal, parsePushRefusal, refusalStillShows, type PushRefusal } from './push-refusal';

describe('v0_35 round 12: refusal records', () => {
  const r: PushRefusal = { sentModifiedAt: 100, desktopModifiedAt: 900, at: 5 };

  it('round-trips, and a malformed value reads as no record', () => {
    expect(parsePushRefusal(encodePushRefusal(r))).toEqual(r);
    expect(parsePushRefusal(null)).toBeNull();
    expect(parsePushRefusal('{')).toBeNull();
    expect(parsePushRefusal('"x"')).toBeNull();
    expect(parsePushRefusal(JSON.stringify({ sentModifiedAt: 100 }))).toBeNull();
    expect(parsePushRefusal(JSON.stringify({ sentModifiedAt: 100, desktopModifiedAt: 'later' }))).toBeNull();
    // A missing time is not a reason to hide the conflict.
    expect(parsePushRefusal(JSON.stringify({ sentModifiedAt: 1, desktopModifiedAt: 2 }))).toEqual({
      sentModifiedAt: 1,
      desktopModifiedAt: 2,
      at: 0,
    });
  });

  it('shows until the phone holds an edit newer than the desktop row', () => {
    expect(refusalStillShows(r, 100)).toBe(true);
    expect(refusalStillShows(r, 899)).toBe(true);
    // The desktop applies a push whose modifiedAt is >= its own, so a tie wins.
    expect(refusalStillShows(r, 900)).toBe(false);
    expect(refusalStillShows(r, 901)).toBe(false);
  });

  it('only Notes keep a refused edit pending; every other type takes the desktop row', () => {
    expect(refusalKeepsPhoneEdit('note')).toBe(true);
    for (const type of ['voice_memo', 'image', 'bookmark', 'pdf', 'file']) {
      expect(refusalKeepsPhoneEdit(type)).toBe(false);
    }
  });
});
