import { isBarSmall, setBarSmall, subscribeBarSmall } from './bar-small';

test('v0_45_1 the bar is told once when it changes, not on every scroll event', () => {
  const heard = jest.fn();
  const stop = subscribeBarSmall(heard);
  for (const small of [true, true, true, false, false]) setBarSmall(small);
  expect(heard).toHaveBeenCalledTimes(2);
  expect(isBarSmall()).toBe(false);
  stop();
  setBarSmall(true);
  expect(heard).toHaveBeenCalledTimes(2);
  setBarSmall(false);
});
