/** A key pressed for the screen itself: no modifier, not held down, not typed into a field, nothing open in front. */
export function isPlainKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return false;
  if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable=true]")) return false;
  return !document.querySelector("[role=dialog], [role=alertdialog], [role=listbox], .ctx-menu");
}
