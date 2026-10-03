// v0.31.17: the colours of a text field's caret, selection handles and selection
// highlight.
//
// React Native's TextInput copies `selectionColor` into `cursorColor` and
// `selectionHandleColor` when those are left out (TextInput.js), and on Android
// `selectionColor` becomes the highlight drawn behind selected text exactly as given:
// no alpha is added. The composer passed `--primary` (cream), so a long-press
// selection was cream text on a solid cream block (contrast 1.08 in the dark theme).
//
// The caret and handles stay `--primary` (checked on the phone 2026-10-02,
// `mobile_test.md` § v0.19.2 "It's the right color"); only the highlight is the
// same hue at `SELECTION_HIGHLIGHT_ALPHA`. The hue always comes from the caller's
// `useTokens()`; this file only sets the alpha (see `lib/color.ts`).

import { withAlpha } from './color'

/** The highlight's opacity over the field. 0.3 keeps `foreground` text above 6:1 on
 *  it in the dark theme and above 9:1 in the light one; a test pins both. */
export const SELECTION_HIGHLIGHT_ALPHA = 0.3

export type TextSelectionColors = {
  cursorColor: string
  selectionHandleColor: string
  selectionColor: string
}

/** The three TextInput colour props for a field lit by `primary` (a hex token). */
export function textSelectionColors(primary: string): TextSelectionColors {
  return {
    cursorColor: primary,
    selectionHandleColor: primary,
    selectionColor: withAlpha(primary, SELECTION_HIGHLIGHT_ALPHA),
  }
}
