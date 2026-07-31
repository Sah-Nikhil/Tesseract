/**
 * v0.20: the WebView's own right-click menu never opens. Every right-click in this
 * app either hits one of our menus (Radix `ContextMenu`, or the hand-rolled
 * `CardContextMenu` the two canvases use) or does nothing at all.
 *
 * **Bubble phase, and this is not a preference.** The obvious-looking version of this
 * listens with `{ capture: true }` so nothing downstream can opt back in. That breaks
 * every Radix menu in the app: Radix wires its handlers through `composeEventHandlers`,
 * which defaults to `checkForDefaultPrevented: true` and therefore **skips its own
 * handler when the event is already `defaultPrevented`**. Capturing at the window marks
 * every right-click before the trigger ever sees it, so the trigger quietly declines to
 * open and the app looks like it lost its context menus. The hand-rolled canvas menus
 * survive that, which is exactly what makes it a confusing bug to read.
 *
 * Running last instead is also sufficient. The only handlers that `stopPropagation()`
 * on `contextmenu` — `CanvasSurface`'s card and box rows, so a card's menu doesn't also
 * open the surface's — already call `preventDefault()` themselves, so the native menu is
 * suppressed there whether or not this listener is reached. **Anything new that stops
 * propagation on `contextmenu` must preventDefault too**, or the native menu returns on
 * that element alone.
 *
 * The cost is that the WebView's *editing* menu goes with it: no right-click
 * cut/copy/paste and no spellcheck suggestions in the note editor or any text field.
 * Keyboard shortcuts still do all of that. If that turns out to bite, the fix is one
 * `closest()` check here for `input, textarea, [contenteditable]` — not a per-screen
 * workaround.
 */
export function suppressNativeContextMenu(): () => void {
  const onContextMenu = (e: MouseEvent) => e.preventDefault();
  window.addEventListener("contextmenu", onContextMenu);
  return () => window.removeEventListener("contextmenu", onContextMenu);
}
