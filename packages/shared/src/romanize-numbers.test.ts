import { describe, expect, test } from 'bun:test';
import places from '../romanize/hi-places.json';
import { joinSplitPhrases, romanizeHindi, spellingSuggestions } from './hindi-script';

const all = (cases: Record<string, string>) => {
  for (const [said, shown] of Object.entries(cases)) expect(`${said} → ${romanizeHindi(said)}`).toBe(`${said} → ${shown}`);
};

describe('v0_40 Hindi numbers as digits in Latin letters', () => {
  test('v0_40 dates said in a row', () => {
    all({
      'बारह तेरह को': '12, 13 ko',
      'चौदह पंद्रह सोलह सत्रह और एक मार्च': '14, 15, 16, 17 aur 1 March',
      'एक से सात तारीख को': '1 se 7 tarikh ko',
      'दो मई को': '2 May ko',
      'एक january को': '1 january ko',
    });
  });

  test('v0_40 amounts, years and clock times', () => {
    all({
      'दो हज़ार छब्बीस': '2026',
      'उन्नीस सौ सैंतालीस': '1947',
      'पच्चीस हज़ार पाँच सौ': '25,500',
      'पाँच लाख': '5 lakh',
      'एक करोड़ बीस लाख': '1,20,00,000',
      'पाँच हज़ार दस हज़ार': '5000, 10,000',
      'साढ़े पाँच बजे': '5:30 baje',
      'पौने एक बजे': '12:45 baje',
      'ग्यारह पैंतालीस बजे': '11:45 baje',
      'दस ग्यारह बजे': '10, 11 baje', // ten or eleven, never 10:11
      'दो हज़ार दो में': '2002 mein',
      'ग्यारह वीं सदी': '11vi sadi',
      'अठारह सौ उन्नासी': '1879',
      'नौ आठ सात छह पाँच चार तीन दो एक शून्य': '9876543210',
    });
  });

  test('v0_40 small everyday numbers and look-alikes stay words', () => {
    all({
      'एक बात बताओ': 'ek baat batao',
      'दो से पांच दिन': 'do se paanch din',
      'मुझे पाँच सौ दो': 'mujhe 500 do', // "give me 500", not 502
      'साढ़े पाँच हज़ार': 'sadhe paanch hazar', // 5500, never 5000
      'सौ लोग': 'sau log',
      'दो, तीन': 'do, teen',
    });
  });

  test('v0_40 a learned spelling wins, and changing a digit teaches nothing', () => {
    expect(romanizeHindi('छब्बीस चौबीस', new Map([['छब्बीस', 'chhabbis']]))).toBe('chhabbis 24');
    expect(spellingSuggestions('छब्बीस को आना', '25 ko aana')).toEqual([]);
  });

  test('v0_40 a number cut by a line boundary joins the two lines', () => {
    const lines = [
      { startMs: 0, endMs: 1000, text: 'साल दो हज़ार' },
      { startMs: 1000, endMs: 2000, text: 'छब्बीस में' },
      { startMs: 2000, endMs: 3000, text: 'मिलते हैं' },
    ];
    expect(joinSplitPhrases(lines).map((l) => [l.text, l.startMs, l.endMs])).toEqual([
      ['साल दो हज़ार छब्बीस में', 0, 2000],
      ['मिलते हैं', 2000, 3000],
    ]);
  });
});

describe('v0_40 places in their usual English spelling', () => {
  test('v0_40 cities are spelled properly, and a place that is also a word is not listed', () => {
    all({ 'कोलकाता से मैसूर': 'Kolkata se Mysore', 'थक गया हूँ': 'thak gaya hoon', 'सूरत अच्छी है': 'surat acchi hai' });
    for (const word of ['गया', 'सूरत', 'पुरी', 'सागर', 'धार', 'कोटा', 'पाली', 'मंडी']) expect(Object.keys(places.places)).not.toContain(word);
  });
});
