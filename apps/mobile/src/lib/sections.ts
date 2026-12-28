// v0.45.1: the phone's three sections and the Vault's views. The names a user reads live here
// and nowhere else, so "Chat" can be reworded in one line.

/** Left to right, as the pager lays them out. `route` is the file under `app/(tabs)/`. The Vault is
 *  last on purpose (the user, 2026-12-28): a swipe left does nothing else there, which leaves it free
 *  for deleting a row. `capture`: whether the section has the + button; Chat has its own field. */
export const SECTIONS = [
  { route: 'chat', label: 'Chat', capture: false },
  { route: 'index', label: 'Home', capture: true },
  { route: 'vault', label: 'Vault', capture: true },
] as const;

export type Section = (typeof SECTIONS)[number];

/** The section a path is in, or `null` for a screen opened over the sections. */
export function sectionForPath(path: string): Section | null {
  const first = path.split(/[?#]/)[0]?.split('/').filter(Boolean)[0] ?? 'index';
  return SECTIONS.find((s) => s.route === first) ?? null;
}

/** Top to bottom in the Views menu. The first one opens with the Vault. */
export const VIEWS = [
  { segment: '', href: '/vault', label: 'Folders', icon: 'folder-outline' },
  { segment: 'stream', href: '/vault/stream', label: 'Stream', icon: 'chatbubble-outline' },
  { segment: 'notes', href: '/vault/notes', label: 'Notes', icon: 'document-text-outline' },
  { segment: 'tags', href: '/vault/tags', label: 'Tags', icon: 'pricetag-outline' },
  { segment: 'timeline', href: '/vault/timeline', label: 'Timeline', icon: 'time-outline' },
] as const;

export type VaultView = (typeof VIEWS)[number];

/** The view a path shows. Anything that isn't one of the others is Folders. */
export function viewForPath(path: string): VaultView {
  const segment = /^\/vault\/([^/?#]+)/.exec(path)?.[1] ?? '';
  return VIEWS.find((v) => v.segment === segment) ?? VIEWS[0];
}
