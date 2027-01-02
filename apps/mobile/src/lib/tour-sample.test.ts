import { cardText, matchedDetail } from './object-card';
import { findSamples, memoDone, memoRecorded, thought } from './tour-sample';

describe('v0_46 the tour sample', () => {
  it('v0_46 "beach house" finds the memo by words that were only spoken', () => {
    const [memo, keys, ...rest] = findSamples('beach house');
    expect(memo?.type).toBe('voice_memo');
    expect(memo?.aiTitle?.toLowerCase()).not.toContain('beach');
    // The card says where: the words show in its second line.
    expect(matchedDetail(memo!, cardText(memo!), 'beach house')).toMatch(/beach house/);
    expect(keys?.type).toBe('note');
    expect(rest).toEqual([]);
  });

  it('v0_46 the search is the app\'s: every word, any order, nothing for nothing', () => {
    expect(findSamples('house beach').length).toBe(findSamples('beach house').length);
    expect(findSamples('beach rice')).toEqual([]);
    expect(findSamples('  ')).toEqual([]);
  });

  it('v0_46 the cards read as the real ones do', () => {
    expect(cardText(thought('t', 'Buy stamps'))).toEqual({ title: 'Buy stamps', detail: null, plain: true });
    expect(cardText(memoRecorded('m', 9000))).toMatchObject({ title: 'Voice memo', detail: '0:09, not transcribed yet' });
    expect(cardText(memoDone('m', 9000)).title).toMatch(/^Goa trip/);
  });
});
