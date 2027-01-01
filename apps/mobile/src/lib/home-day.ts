// v0.45.1: brings Home back to today when something was just captured, so the new card is there to see.
// A day the user picked belongs to one `turn`; a capture starts the next one, and Home then ignores it.

let turn = 0;
const listeners = new Set<() => void>();

export function homeTurn(): number {
  return turn;
}

export function showTodayOnHome(): void {
  turn += 1;
  listeners.forEach((listener) => listener());
}

export function subscribeHomeTurn(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
