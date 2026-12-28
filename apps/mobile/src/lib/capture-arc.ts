// v0.45.1: the four choices that slide out from under the + button.

/** In the order they leave the button: the one that travels furthest, to the top, goes first.
 *  `angle` is degrees counter-clockwise from the right, so 90 is straight above the button and
 *  180 is level with it on the left. */
export const ARC_CHOICES = [
  { key: 'photo', label: 'Photo', icon: 'camera-outline', angle: 90 },
  { key: 'voice', label: 'Voice', icon: 'mic-outline', angle: 120 },
  { key: 'thought', label: 'Thought', icon: 'pencil-outline', angle: 150 },
  { key: 'file', label: 'File', icon: 'attach-outline', angle: 180 },
] as const;

export type ArcKey = (typeof ARC_CHOICES)[number]['key'];

/** From the button's centre to a choice's centre, in dp. */
export const ARC_RADIUS = 116;
/** Where every choice comes out: a little below level, so it rises to its place. */
export const ARC_START = 200;
/** Between one choice leaving and the next. */
export const ARC_STAGGER_MS = 85;
export const ARC_OUT_MS = 200;
export const ARC_SWEEP_MS = 460;
export const ARC_CLOSE_MS = 180;

/** Where a choice is, from the button's centre, `out` (0..1) of the way out and `swept` (0..1) of
 *  the way from the start to its own angle. Screen coordinates: up is negative. */
export function arcPoint(angle: number, out: number, swept: number): { x: number; y: number } {
  'worklet';
  const at = ((ARC_START + (angle - ARC_START) * swept) * Math.PI) / 180;
  return { x: Math.cos(at) * ARC_RADIUS * out, y: -Math.sin(at) * ARC_RADIUS * out };
}
