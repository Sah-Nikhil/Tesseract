import { HEX } from '@tesseract/shared';

import { EDITOR_INSET_PX, editorCss } from './editor-css';

/** The declarations inside the first `selector { … }` block. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return '';
  return css.slice(start, css.indexOf('}', start));
}

describe('v0_31_17 the note editor CSS follows the app', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const t = HEX[scheme];
    const css = editorCss(t);

    test(`v0_31_17 ${scheme}: the body is inset like the title, not at x=0`, () => {
      expect(EDITOR_INSET_PX).toBe(14);
      const body = rule(css, '.ProseMirror');
      expect(body).toContain(`padding-left: ${EDITOR_INSET_PX}px;`);
      expect(body).toContain(`padding-right: ${EDITOR_INSET_PX}px;`);
    });

    test(`v0_31_17 ${scheme}: the caret and the selection are --primary`, () => {
      expect(rule(css, '.ProseMirror')).toContain(`caret-color: ${t.primary};`);
      const selection = rule(css, '::selection');
      expect(selection).toContain(`background-color: ${t.primary};`);
      expect(selection).toContain(`color: ${t['primary-foreground']};`);
    });

    test(`v0_31_17 ${scheme}: the page takes the palette, not tentap's stock colours`, () => {
      const all = rule(css, '*');
      expect(all).toContain(`background-color: ${t.background};`);
      expect(all).toContain(`color: ${t.foreground};`);
      expect(css).not.toContain('#1C1C1E');
    });

    test(`v0_31_17 ${scheme}: it survives tentap's injection into a JS template literal`, () => {
      // tentap writes the CSS as `cssContent = \`${css}\`` (RichText/utils.ts); a
      // backtick or `${` would end the literal and the whole style tag would be lost.
      expect(css).not.toContain('`');
      expect(css).not.toContain('${');
    });
  }
});
