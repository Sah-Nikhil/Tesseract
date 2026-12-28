// v0.45.1: whether the section pill is shrunk. A store and not state in the layout, because a list tells
// it on every scroll event and only a change may draw anything again.

let small = false;
const listeners = new Set<() => void>();

export function isBarSmall(): boolean {
  return small;
}

export function setBarSmall(next: boolean): void {
  if (next === small) return;
  small = next;
  listeners.forEach((listener) => listener());
}

export function subscribeBarSmall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
