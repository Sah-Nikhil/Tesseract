/** A busiest day smaller than this counts as this, so that one note is never a full dot. */
const FULL_DOT_MIN = 8;

/**
 * How strong a day's dot is, 0 (nothing) to 4 (as busy as it gets), in the desktop Timeline's calendar and
 * on the phone's Home. Measured against the busiest day by square root, so one day of importing hundreds of
 * files doesn't fade all the others.
 */
export function dotStep(count: number, busiestDay: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const share = Math.sqrt(count / Math.max(busiestDay, FULL_DOT_MIN));
  return Math.min(4, Math.max(1, Math.round(4 * share))) as 1 | 2 | 3 | 4;
}
