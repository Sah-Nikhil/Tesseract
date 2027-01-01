import { draftAfterSend } from './draft-after-send';

describe('v0_45_1 the text box after a thought is stored', () => {
  test('v0_45_1 the stored text goes', () => {
    expect(draftAfterSend('buy milk', 'buy milk')).toBe('');
  });
  test('v0_45_1 what was typed while it saved stays', () => {
    expect(draftAfterSend('buy milk\nand call', 'buy milk')).toBe('and call');
  });
  test('v0_45_1 text changed in the middle is never cut', () => {
    expect(draftAfterSend('buy oat milk', 'buy milk')).toBe('buy oat milk');
    expect(draftAfterSend('', 'buy milk')).toBe('');
  });
});
