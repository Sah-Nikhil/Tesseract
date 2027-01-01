// v0.45.1: whether the profile menu is open. The circle that opens it is in the sections' top bar, and the
// menu is drawn over the whole app, + button included (`components/shell/app-shell.tsx`).

let open = false;
const listeners = new Set<() => void>();

export function profileMenuOpen(): boolean {
  return open;
}

export function setProfileMenuOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  listeners.forEach((listener) => listener());
}

export function subscribeProfileMenu(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
