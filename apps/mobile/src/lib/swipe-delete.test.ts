import { swipeDeletes } from './swipe-delete';

test('v0_45_1 a card is deleted by a long swipe or a flick, never by a touch or by taking it back', () => {
  expect(swipeDeletes(150, 0, 400)).toBe(true);
  expect(swipeDeletes(70, 1200, 400)).toBe(true);
  expect(swipeDeletes(100, 0, 400)).toBe(false);
  expect(swipeDeletes(30, 3000, 400)).toBe(false);
  expect(swipeDeletes(300, -600, 400)).toBe(false);
});
