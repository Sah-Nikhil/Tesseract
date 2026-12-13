// The CSS injected into the note editor's WebView (tentap, `note/[id].tsx`).
//
// The editor body is a WebView, so it is NOT reachable by Tailwind classes or the
// app's CSS tokens — tentap styles it with injected CSS, and its stock
// `darkEditorTheme` hardcodes #1C1C1E, which is not our palette. The caller passes
// `useTokens()` so the editor matches the app (and desktop) in both themes.
//
// v0.31.17 (2026-10-02 phone run): tentap's page sets `body { margin: 0; padding: 0 }`
// and nothing else gives the text an inset, so the body sat at x=0 under a title
// inset 14 dp. The caret and the selection follow `--primary`, like every RN text
// field here (`cursorColor`/`selectionColor`). Android draws the selection *handles*
// of a WebView natively from the Activity theme, so CSS can't reach those.
//
// v0.35: the body is in Switzer, like the rest of the app. A WebView can't see the app's
// fonts, and it may refuse a local file from a page with no origin, so the font travels
// inside the CSS (`editor-font.ts`). Without it the body fell back to Roboto.
//
// Pure, no native imports, so jest can pin it.

import type { Palette } from '@tesseract/shared';

import { SWITZER_REGULAR_BASE64, SWITZER_SEMIBOLD_BASE64 } from './editor-font';

/** The title row's `px-4`: 1rem, which NativeWind makes 14 px. A CSS px in tentap's
 *  `width=device-width` page is one dp, so the body lines up with the title. */
export const EDITOR_INSET_PX = 14;

export function editorCss(t: Palette): string {
  return `
  @font-face {
    font-family: Switzer;
    font-weight: 400;
    src: url(data:font/ttf;base64,${SWITZER_REGULAR_BASE64}) format('truetype');
  }
  @font-face {
    font-family: Switzer;
    font-weight: 600;
    src: url(data:font/ttf;base64,${SWITZER_SEMIBOLD_BASE64}) format('truetype');
  }
  * {
    background-color: ${t.background};
    color: ${t.foreground};
  }
  .ProseMirror {
    font-family: Switzer, sans-serif;
    font-size: 15px;
    line-height: 21px;
    padding-left: ${EDITOR_INSET_PX}px;
    padding-right: ${EDITOR_INSET_PX}px;
    caret-color: ${t.primary};
  }
  ::selection {
    background-color: ${t.primary};
    color: ${t['primary-foreground']};
  }
  blockquote {
    border-left: 3px solid ${t.border};
    padding-left: 1rem;
  }
  code {
    background-color: ${t['code-bg']};
    color: ${t['code-text']};
  }
  a {
    color: ${t['accent-text']};
  }
  .highlight-background {
    background-color: ${t['accent-subtle']};
  }
`;
}
