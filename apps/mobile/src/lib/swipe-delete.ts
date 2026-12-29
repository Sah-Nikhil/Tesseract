/** Whether letting go of a card here deletes it: a third of the screen, or a real flick that has already
 *  moved it. `velocity` is in dp a second. */
export function swipeDeletes(x: number, velocity: number, width: number): boolean {
  'worklet';
  if (velocity < -200) return false;
  return x > width * 0.34 || (x > 56 && velocity > 900);
}
