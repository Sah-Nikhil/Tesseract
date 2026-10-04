/**
 * v0.31.15: how a count reads inside a small badge, on both apps. Past `BADGE_MAX` it
 * reads "99+": the user saw "508" on the desktop's Insights badge, three digits squeezed
 * into a 14 px pill, and the exact number past a hundred tells nothing a "99+" doesn't.
 * "9+" would hide the difference between 12 and 80, which still matters. The exact
 * number stays in the badge's tooltip or accessibility label.
 */
export const BADGE_MAX = 99;

export function formatBadgeCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  const whole = Math.floor(n);
  return whole > BADGE_MAX ? `${BADGE_MAX}+` : String(whole);
}
