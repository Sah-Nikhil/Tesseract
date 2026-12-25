# 0047 — Tooltips are drawn by one layer, from `title`

**Status:** accepted (2026-09-25). Built in v0.30.9. Desktop only. The rejected option is
written out in full below on purpose: the user asked to keep it as the way back.

## Context

About 80 elements in the desktop app say what they do through a `title` attribute: icon
buttons (Restore, Delete permanently now, Rename), the rail, truncated names, the two status
pills. The WebView draws those as the system tooltip, in Windows' font and colours, light
even in dark mode, and CSS cannot reach it. v0.30.8 fixed the same problem for "Are you
sure?" (the dialog plugin's message box). `components/ui/tooltip.tsx`, shadcn's Radix
tooltip, was already in the repo and used nowhere. Excalidraw's toolbar also uses `title`.

## Decision

**One component, `components/TooltipLayer.tsx`, mounted once in `main.tsx`, draws every
`title` in the app. Code keeps writing `title="…"`.**

- While the mouse rests on a titled element, the layer lifts the title off and shows the
  app's bubble instead. The system tooltip needs the attribute to still be there when its own
  timer fires, so it never appears. The title goes back the moment the mouse leaves, so at
  rest the DOM is exactly what React wrote.
- An element with no text of its own (an icon button) gets the title as `aria-label` while
  it is lifted, so it keeps its accessible name.
- Mouse only, like the system tooltip. Below the element, flipping above near the bottom
  edge. `data-tip-side` on the element or any ancestor asks for another side; the rail's
  `<nav>` says `right`. 500 ms before the first tooltip, none when moving straight to a
  neighbour. A click, a key, a scroll or the window losing focus hides it until the mouse
  moves to something else.
- It sits in `main.tsx` beside `<App />`, not inside App, because App returns early for
  Loading, First run and the drawing editor. Mounted inside App, the drawing editor had no
  tooltips at all (found by the v0.30.9 spec).
- It looks like `ui/tooltip.tsx`: the foreground colour as background, 12 px, an arrow.
  **Changed in v0.40.4** (the user found it boxy): the menu colours, a thin border, rounder corners, a soft
  shadow and no arrow. A folder's contents (name, then an icon and a count per kind) are the first tooltip a string
  can't hold, so that one uses `ui/tooltip.tsx` in the same look (`components/FolderTip.tsx`). A day in the Timeline's calendar has the same card (`components/DayCard.tsx`), placed by hand beside the whole
  calendar so that it covers no dot. Both are for the mouse only, like the rest.
  Placement is `lib/tooltipPosition.ts`, pure and unit-tested.

## Rejected, and kept as the way back: a Radix `<Tooltip>` at every site

Each titled element would be wrapped in shadcn's tooltip and lose its `title`:

```tsx
<Tooltip>
  <TooltipTrigger asChild>
    <button aria-label="Restore" onClick={restore}>
      <Undo2 size={14} />
    </button>
  </TooltipTrigger>
  <TooltipContent side="bottom">Restore</TooltipContent>
</Tooltip>
```

**Why not now:** about 80 edits in about 20 files, and every icon button needs a
hand-written `aria-label` or it loses its name. A plain `title=` written later gets the
system tooltip again, and a test can't simply ban `title=` because many of our own
components take a `title` prop (section headings, dialogs, `PageHeader`). It also doesn't
reach Excalidraw.

**When it would be the right call:** a tooltip needs content a string can't hold (a
keyboard shortcut chip, a link, formatting); tooltips must show on keyboard focus with proper
`aria-describedby` wiring; or lifting the title stops working in some WebView2 update.

**How to switch:**

1. Put `<TooltipProvider delayDuration={500} skipDelayDuration={300}>` around `<App />` in
   `main.tsx`, where `TooltipLayer` is now.
2. Find every `title=` on a DOM element: `rg -n ' title=' apps/desktop/src -g '*.tsx'`, and
   skip the hits that are props of our own components. Wrap each in the pattern above, with
   `side="bottom"` (the rail: `side="right"`), and add `aria-label` where the element has no
   text of its own.
3. Delete `TooltipLayer.tsx`, `lib/tooltipPosition.ts`, their tests
   (`tooltipPosition.test.ts`, `tests/visual/tooltip.spec.ts`), and `data-tip-side` in
   `App.tsx`.
4. Add a scan test under `scripts/lib/` that bans `title=` on lowercase JSX elements in
   `apps/desktop/src`, like `no-window-dialogs.test.ts`.
5. Excalidraw's toolbar goes back to the system tooltip unless something else covers it.

The two can run side by side during a gradual switch: an element moved to Radix has no
`title`, so the layer never sees it.

## Consequences

- Every `title` gets the app's tooltip, including ones added later and Excalidraw's toolbar.
  Excalidraw's own tooltips (the zoom buttons, for example) keep Excalidraw's style.
- The layer changes the DOM behind React's back for as long as the mouse rests: the title is
  removed and an `aria-label` may be added. If React removes that title during the hover,
  React finds nothing to remove and the old title comes back on leave. Rare; written down in
  the component. If the layer ever fails, the system tooltip returns and nothing else breaks.
- `getByTitle` in the specs still works, except on the element the mouse is resting on.
- `title=""` still opts an element out of its parent's tooltip.
- Screen readers: nothing changes at rest. During a hover, an element with visible text loses
  the title as its accessible description, never its name.
- `components/ui/tooltip.tsx` stays in the repo for the day a tooltip needs rich content.
