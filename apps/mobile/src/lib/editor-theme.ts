// The native theme of the note editor (tentap, `note/[id].tsx`): the WebView's
// background and the formatting toolbar above the keyboard. Its partner
// `editor-css.ts` styles the text inside the WebView.
//
// tentap deep-merges this over its own `defaultEditorTheme`, which paints every
// surface white. Any colour left out here stays white in dark mode: the 2026-10-08
// phone run found the toolbar a white strip with near-invisible icons, because only
// `toolbarBody` was set and each button (`toolbarButton`) and icon box
// (`iconWrapper`) kept their white. The test walks tentap's default theme, so a
// colour it adds in a future version fails there instead of on the phone.
//
// Pure, no native imports, so jest can pin it.

import type { Palette } from '@tesseract/shared';

export function editorTheme(t: Palette) {
  return {
    webview: { backgroundColor: t.background },
    webviewContainer: { backgroundColor: t.background },
    toolbar: {
      toolbarBody: { backgroundColor: t.card, borderTopColor: t.border, borderBottomColor: t.border },
      toolbarButton: { backgroundColor: t.card },
      iconWrapper: { backgroundColor: t.card },
      iconWrapperActive: { backgroundColor: t.accent },
      icon: { tintColor: t.foreground },
      iconActive: { tintColor: t.primary },
      iconDisabled: { tintColor: t['muted-foreground'] },
      // The bar that replaces the toolbar while adding a link.
      linkBarTheme: {
        addLinkContainer: { backgroundColor: t.card, borderTopColor: t.border, borderBottomColor: t.border },
        linkInput: { backgroundColor: t.card, color: t.foreground },
        placeholderTextColor: t['muted-foreground'],
        doneButton: { backgroundColor: t.primary },
        doneButtonText: { color: t['primary-foreground'] },
      },
    },
  };
}
