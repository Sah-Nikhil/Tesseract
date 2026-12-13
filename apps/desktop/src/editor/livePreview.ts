/**
 * v0.34: the note editor behaves like Obsidian's live preview.
 *
 * Tiptap turns `# ` into a heading and `> ` into a quote, and until now the typed
 * marker was gone for good: there was no way to change a heading's level, or turn it
 * back into a paragraph, short of retyping the line. Obsidian keeps the markdown in
 * the text and hides it off the active line. We store Tiptap JSON (ADR-0016), so the
 * marker cannot be text; instead it is *drawn* back while the caret is on the line:
 *
 *   - a node decoration puts `data-md-marker="## "` on the active heading (and
 *     `"> "` on a paragraph inside a quote), and `editor.css` paints it with
 *     `::before` in the muted colour. Nothing is stored, nothing is selectable, and
 *     the caret sits after the marker like it does in Obsidian;
 *   - Backspace at a heading's start removes one `#` (`###` -> `##` -> `#` ->
 *     paragraph), and typing `#` there adds one, which is what editing the marker
 *     text would do.
 *
 * The same file holds the other keyboard rules the v0.34 report asked for, because
 * they share one extension and one priority: lettered lists (`a. `), a table from a
 * `| a | b |` line on Enter, and Backspace/Delete next to an image selecting it
 * before deleting it.
 *
 * Every rule is a plain ProseMirror command `(state, dispatch) => boolean` so the
 * tests can run it against an `EditorState` without a DOM (`livePreview.test.ts`).
 */
import { Extension, wrappingInputRule } from "@tiptap/core";
import type { Node as PMNode, NodeType } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type Dispatch = ((tr: Transaction) => void) | undefined;

// ---------------------------------------------------------------------------
// Markers on the active line
// ---------------------------------------------------------------------------

/** The markdown a heading of `level` was typed as, with its trailing space. */
export function headingMarker(level: number): string {
  return `${"#".repeat(Math.max(1, Math.min(6, level)))} `;
}

/**
 * The marker text for the block the selection is in, or null when that block has
 * none. A paragraph in a quote gets `> ` per level of quoting; a heading gets its
 * `#`s (after any `> `). A selection that spans blocks shows nothing, as in
 * Obsidian, where only the line the caret is on reveals its syntax.
 */
export function activeMarker(state: EditorState): { pos: number; marker: string } | null {
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.depth === 0) return null;
  let quotes = 0;
  for (let d = $from.depth - 1; d > 0; d--) {
    if ($from.node(d).type.name === "blockquote") quotes++;
  }
  const block = $from.parent;
  let marker = "> ".repeat(quotes);
  if (block.type.name === "heading") marker += headingMarker(Number(block.attrs.level));
  if (!marker) return null;
  return { pos: $from.before(), marker };
}

export const livePreviewKey = new PluginKey<{ focused: boolean }>("livePreview");

function markerDecorations(state: EditorState): DecorationSet {
  const focused = livePreviewKey.getState(state)?.focused ?? false;
  if (!focused) return DecorationSet.empty;
  const active = activeMarker(state);
  if (!active) return DecorationSet.empty;
  const node = state.doc.nodeAt(active.pos);
  if (!node) return DecorationSet.empty;
  return DecorationSet.create(state.doc, [
    Decoration.node(active.pos, active.pos + node.nodeSize, {
      class: "md-marker-line",
      "data-md-marker": active.marker,
    }),
  ]);
}

/**
 * The marker plugin. Markers show only while the editor has focus: an unfocused
 * note (or a Canvas card that is not being edited) reads as clean formatted text.
 */
function markerPlugin(): Plugin {
  return new Plugin<{ focused: boolean }>({
    key: livePreviewKey,
    state: {
      init: () => ({ focused: false }),
      apply(tr, prev) {
        const meta = tr.getMeta(livePreviewKey) as { focused: boolean } | undefined;
        return meta ?? prev;
      },
    },
    props: {
      decorations: markerDecorations,
      handleDOMEvents: {
        focus(view) {
          view.dispatch(view.state.tr.setMeta(livePreviewKey, { focused: true }));
          return false;
        },
        blur(view) {
          view.dispatch(view.state.tr.setMeta(livePreviewKey, { focused: false }));
          return false;
        },
      },
      handleTextInput(view, from, to, text) {
        if (text !== "#" || from !== to) return false;
        return raiseHeadingAtStart(view.state, view.dispatch);
      },
    },
  });
}

/** Caret at offset 0 of a heading, nothing selected: the heading node and its position. */
function headingAtStart(state: EditorState): { node: PMNode; pos: number } | null {
  const { selection } = state;
  if (!selection.empty || !(selection instanceof TextSelection)) return null;
  const { $from } = selection;
  if ($from.parentOffset !== 0 || $from.parent.type.name !== "heading") return null;
  return { node: $from.parent, pos: $from.before() };
}

/**
 * Backspace at a heading's start: one `#` fewer. `###` -> `##` -> `#` -> paragraph.
 * Returns false anywhere else so the normal Backspace runs.
 */
export function lowerHeadingAtStart(state: EditorState, dispatch?: Dispatch): boolean {
  const at = headingAtStart(state);
  if (!at) return false;
  const level = Number(at.node.attrs.level);
  if (dispatch) {
    const tr =
      level > 1
        ? state.tr.setNodeMarkup(at.pos, undefined, { ...at.node.attrs, level: level - 1 })
        : state.tr.setNodeMarkup(at.pos, state.schema.nodes.paragraph);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** `#` typed at a heading's start: one `#` more, up to `######`. */
export function raiseHeadingAtStart(state: EditorState, dispatch?: Dispatch): boolean {
  const at = headingAtStart(state);
  if (!at) return false;
  const level = Number(at.node.attrs.level);
  if (level >= 6) return false;
  if (dispatch) {
    dispatch(state.tr.setNodeMarkup(at.pos, undefined, { ...at.node.attrs, level: level + 1 }));
  }
  return true;
}

// ---------------------------------------------------------------------------
// Lettered lists
// ---------------------------------------------------------------------------

/**
 * `a. ` at the start of a line starts a lettered list (an ordered list, `type="a"`).
 *
 * The Roman-numeral letters (c, d, i, l, m, v, x) are left out on purpose: the
 * markdown codec reads a list that starts `c.` or `i.` as Roman numerals, so a
 * lettered list starting there would come back renumbered after a save and reload
 * (and its next save would corrupt the markers). `i. ` stays a plain paragraph.
 */
export const letteredListInputRegex = /^([abefghjknopqrstuwyz])\.\s$/;

/** The ordered-list attrs for a lettered marker: `c. ` starts at 3. */
export function letteredListAttrs(letter: string): { type: "a"; start: number } {
  return { type: "a", start: letter.charCodeAt(0) - 96 };
}

function letteredListRule(type: NodeType) {
  return wrappingInputRule({
    find: letteredListInputRegex,
    type,
    getAttributes: (match) => letteredListAttrs(match[1]),
    // Joins a lettered list directly above when this letter continues it, the way
    // `3. ` after a two-item numbered list does.
    joinPredicate: (match, node) =>
      node.attrs.type === "a" &&
      node.childCount + Number(node.attrs.start) === letteredListAttrs(match[1]).start,
  });
}

// ---------------------------------------------------------------------------
// Tables from a `| a | b |` line
// ---------------------------------------------------------------------------

/**
 * The cells of a markdown table row typed on one line, or null when the line is
 * not one. `| a | b |` -> `["a", "b"]`. A GFM separator row (`|---|:--:|`) is not a
 * header, so it is null too. The line must start and end with `|`.
 */
export function parseTableRowText(text: string): string[] | null {
  const line = text.trim();
  if (line.length < 3 || !line.startsWith("|") || !line.endsWith("|")) return null;
  const cells = line
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());
  if (cells.length === 0) return null;
  if (cells.every((c) => /^:?-+:?$/.test(c))) return null;
  return cells;
}

/**
 * Enter at the end of a paragraph that reads `| a | b |`: replace it with a table
 * whose header row holds those cells and one empty body row, caret in the first body
 * cell. False (normal Enter) anywhere else, inside a table, or when the schema has
 * no table (the Canvas card's editor).
 */
export function textToTable(state: EditorState, dispatch?: Dispatch): boolean {
  const { selection, schema } = state;
  const { table, tableRow, tableHeader, tableCell, paragraph } = schema.nodes;
  if (!table || !tableRow || !tableHeader || !tableCell) return false;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parent.type !== paragraph || $from.parentOffset !== $from.parent.content.size) return false;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.spec.tableRole) return false;
  }
  // Only a line of plain, unformatted text converts. A wikilink chip, an inline image,
  // a hard break or any mark would be flattened (or, for an atom, silently dropped,
  // since `textContent` skips it) when the line is rebuilt as plain cells.
  let plain = true;
  $from.parent.forEach((child) => {
    if (!child.isText || child.marks.length > 0) plain = false;
  });
  if (!plain) return false;
  const cells = parseTableRowText($from.parent.textContent);
  if (!cells) return false;

  const header = tableRow.create(
    null,
    cells.map((c) => tableHeader.create(null, paragraph.create(null, c ? schema.text(c) : null))),
  );
  const body = tableRow.create(
    null,
    cells.map(() => tableCell.create(null, paragraph.create())),
  );
  const tableNode = table.create(null, [header, body]);

  const from = $from.before();
  const to = $from.after();
  const parent = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  if (!parent.canReplaceWith(index, index + 1, table)) return false;

  if (dispatch) {
    // A table as the last block would leave nowhere to type below it except the
    // gap cursor, which nobody finds; Obsidian always has a line after.
    const isLast = index === parent.childCount - 1;
    const nodes = isLast ? [tableNode, paragraph.create()] : [tableNode];
    const tr = state.tr.replaceWith(from, to, nodes);
    // table(1) > header row(1) + header cells > body row(1) > cell(1) > paragraph(1)
    const bodyCellText = from + 1 + header.nodeSize + 1 + 1 + 1;
    tr.setSelection(TextSelection.create(tr.doc, bodyCellText));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

// ---------------------------------------------------------------------------
// Images: select first, delete second
// ---------------------------------------------------------------------------

function isSelectableBlockAtom(node: PMNode | null | undefined): node is PMNode {
  return !!node && node.isAtom && node.isBlock && NodeSelection.isSelectable(node);
}

/**
 * Backspace at the start of a line just below an image (or any other selectable
 * block atom, like a divider) selects it instead of deleting it, which is what
 * ProseMirror's `joinBackward` did: the image vanished on one keypress with nothing
 * to show it was about to. A second Backspace deletes the selected image; Undo
 * brings it back.
 */
export function selectAtomBefore(state: EditorState, dispatch?: Dispatch): boolean {
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== 0 || $from.depth === 0) return false;
  const $cut = state.doc.resolve($from.before());
  const before = $cut.nodeBefore;
  if (!isSelectableBlockAtom(before)) return false;
  if (dispatch) {
    dispatch(state.tr.setSelection(NodeSelection.create(state.doc, $cut.pos - before.nodeSize)).scrollIntoView());
  }
  return true;
}

/** Delete at the end of a line just above an image: select it first, as above. */
export function selectAtomAfter(state: EditorState, dispatch?: Dispatch): boolean {
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size || $from.depth === 0) {
    return false;
  }
  const $cut = state.doc.resolve($from.after());
  const after = $cut.nodeAfter;
  if (!isSelectableBlockAtom(after)) return false;
  if (dispatch) {
    dispatch(state.tr.setSelection(NodeSelection.create(state.doc, $cut.pos)).scrollIntoView());
  }
  return true;
}

// ---------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------

/**
 * Shared by the Notes editor and the Canvas's inline note card
 * (`editor/extensions.ts`), so a heading edits the same way in both.
 *
 * Priority 1000: above StarterKit's keymaps (100), whose Backspace would otherwise
 * clear a heading straight to a paragraph and whose `joinBackward` deletes an image.
 */
export const LivePreview = Extension.create({
  name: "livePreview",
  priority: 1000,

  addKeyboardShortcuts() {
    const run = (cmd: (s: EditorState, d?: Dispatch) => boolean) => () =>
      cmd(this.editor.state, this.editor.view.dispatch);
    return {
      // `undoInputRule` first: Backspace straight after `## ` gives the typed text
      // back, the convention every Tiptap rule follows.
      Backspace: () =>
        this.editor.commands.undoInputRule() || run(lowerHeadingAtStart)() || run(selectAtomBefore)(),
      Delete: run(selectAtomAfter),
      Enter: run(textToTable),
    };
  },

  addInputRules() {
    const orderedList = this.editor.schema.nodes.orderedList;
    return orderedList ? [letteredListRule(orderedList)] : [];
  },

  addProseMirrorPlugins() {
    return [markerPlugin()];
  },
});
