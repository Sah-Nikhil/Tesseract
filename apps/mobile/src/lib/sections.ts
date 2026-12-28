// v0.45.1: the phone's three sections and the Vault's views. The names a user reads live here
// and nowhere else, so "Chat" can be reworded in one line.

/** Left to right, as the pager lays them out. `route` is the file under `app/(tabs)/`. */
export const SECTIONS = [
  { route: 'vault', label: 'Vault' },
  { route: 'index', label: 'Home' },
  { route: 'chat', label: 'Chat' },
] as const;

/** Top to bottom in the Views menu. The first one opens with the Vault. */
export const VIEWS = [
  { segment: '', href: '/vault', label: 'Folders', icon: 'folder-outline' },
  { segment: 'stream', href: '/vault/stream', label: 'Stream', icon: 'chatbubble-outline' },
  { segment: 'notes', href: '/vault/notes', label: 'Notes', icon: 'document-text-outline' },
  { segment: 'timeline', href: '/vault/timeline', label: 'Timeline', icon: 'time-outline' },
] as const;

export type VaultView = (typeof VIEWS)[number];

/** The view a path shows. Anything that isn't one of the others is Folders. */
export function viewForPath(path: string): VaultView {
  const segment = /^\/vault\/([^/?#]+)/.exec(path)?.[1] ?? '';
  return VIEWS.find((v) => v.segment === segment) ?? VIEWS[0];
}
