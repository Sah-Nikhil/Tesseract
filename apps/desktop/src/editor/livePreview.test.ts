import { describe, expect, test } from "bun:test";
import { getSchema, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  activeMarker,
  headingMarker,
  letteredListAttrs,
  letteredListInputRegex,
  lowerHeadingAtStart,
  parseTableRowText,
  raiseHeadingAtStart,
  selectAtomAfter,
  selectAtomBefore,
  textToTable,
} from "./livePreview";

// The Notes editor's node set (NoteEditor.tsx), minus the wikilink node these
// commands never look at. Built headless: the commands are plain ProseMirror
// commands, so no DOM or Editor is needed.
const schema = getSchema([StarterKit, Image, Table.configure({ resizable: false }), TableRow, TableHeader, TableCell]);
// The Canvas card's node set: no table.
const cardSchema = getSchema([StarterKit]);

const p = (text?: string): JSONContent => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const h = (level: number, text: string): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});
const img: JSONContent = { type: "image", attrs: { src: "file:///a.png" } };

function stateOf(content: JSONContent[], cursor: (doc: EditorState["doc"]) => number, s = schema) {
  const doc = s.nodeFromJSON({ type: "doc", content });
  return EditorState.create({ doc, selection: TextSelection.create(doc, cursor(doc)) });
}

/** Position of offset `offset` inside the `index`-th top-level block. */
function inBlock(index: number, offset = 0) {
  return (doc: EditorState["doc"]) => {
    let pos = 0;
    for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
    return pos + 1 + offset;
  };
}

function apply(state: EditorState, cmd: (s: EditorState, d?: (tr: Transaction) => void) => boolean) {
  let next = state;
  const handled = cmd(state, (tr) => {
    next = state.apply(tr);
  });
  return { handled, next };
}

describe("v0_34 heading markers", () => {
  test("v0_34 the marker is the heading's #s plus a space", () => {
    expect(headingMarker(1)).toBe("# ");
    expect(headingMarker(3)).toBe("### ");
  });

  test("v0_34 the active heading and quoted paragraph get markers, a plain paragraph none", () => {
    expect(activeMarker(stateOf([h(2, "Title")], inBlock(0, 2)))?.marker).toBe("## ");
    expect(activeMarker(stateOf([p("plain")], inBlock(0, 1)))).toBeNull();
    const quoted = stateOf([{ type: "blockquote", content: [p("said")] }], (doc) => 2 + 0 * doc.nodeSize);
    expect(activeMarker(quoted)?.marker).toBe("> ");
  });

  test("v0_34 Backspace at a heading's start lowers it one level, then to a paragraph", () => {
    let state = stateOf([h(3, "Title")], inBlock(0));
    for (const expected of [2, 1]) {
      const r = apply(state, lowerHeadingAtStart);
      expect(r.handled).toBe(true);
      state = r.next;
      expect(state.doc.child(0).type.name).toBe("heading");
      expect(state.doc.child(0).attrs.level).toBe(expected);
    }
    const last = apply(state, lowerHeadingAtStart);
    expect(last.handled).toBe(true);
    expect(last.next.doc.child(0).type.name).toBe("paragraph");
    expect(last.next.doc.child(0).textContent).toBe("Title");
  });

  test("v0_34 Backspace inside a heading's text is left to the normal Backspace", () => {
    expect(apply(stateOf([h(2, "Title")], inBlock(0, 3)), lowerHeadingAtStart).handled).toBe(false);
    expect(apply(stateOf([p("Title")], inBlock(0)), lowerHeadingAtStart).handled).toBe(false);
  });

  test("v0_34 # typed at a heading's start raises its level, stopping at 6", () => {
    const r = apply(stateOf([h(1, "Title")], inBlock(0)), raiseHeadingAtStart);
    expect(r.handled).toBe(true);
    expect(r.next.doc.child(0).attrs.level).toBe(2);
    expect(apply(stateOf([h(6, "Title")], inBlock(0)), raiseHeadingAtStart).handled).toBe(false);
    expect(apply(stateOf([h(1, "Title")], inBlock(0, 2)), raiseHeadingAtStart).handled).toBe(false);
  });
});

describe("v0_34 lettered lists", () => {
  test("v0_34 a. starts a lettered list at a, b. at 2; Roman letters, 1. and prose do not match", () => {
    expect(letteredListInputRegex.exec("a. ")?.[1]).toBe("a");
    expect(letteredListAttrs("a")).toEqual({ type: "a", start: 1 });
    expect(letteredListAttrs("b")).toEqual({ type: "a", start: 2 });
    // Roman-numeral letters would reload as Roman numerals from markdown: no rule.
    for (const l of ["c", "d", "i", "l", "m", "v", "x"]) {
      expect(letteredListInputRegex.test(`${l}. `)).toBe(false);
    }
    expect(letteredListInputRegex.test("1. ")).toBe(false);
    expect(letteredListInputRegex.test("ab. ")).toBe(false);
    expect(letteredListInputRegex.test("a.")).toBe(false);
  });
});

describe("v0_34 tables from a | a | b | line", () => {
  test("v0_34 a pipe line parses to its cells; separators and prose do not", () => {
    expect(parseTableRowText("| a | b |")).toEqual(["a", "b"]);
    expect(parseTableRowText("|Name|Age|City|")).toEqual(["Name", "Age", "City"]);
    expect(parseTableRowText("| --- | :-: |")).toBeNull();
    expect(parseTableRowText("a | b")).toBeNull();
    expect(parseTableRowText("| a | b")).toBeNull();
    expect(parseTableRowText("||")).toBeNull();
  });

  test("v0_34 Enter at the end of | a | b | makes a header row and an empty body row", () => {
    const state = stateOf([p("| a | b |")], inBlock(0, "| a | b |".length));
    const { handled, next } = apply(state, textToTable);
    expect(handled).toBe(true);
    const table = next.doc.child(0);
    expect(table.type.name).toBe("table");
    expect(table.childCount).toBe(2);
    expect(table.child(0).child(0).type.name).toBe("tableHeader");
    expect(table.child(0).child(0).textContent).toBe("a");
    expect(table.child(0).child(1).textContent).toBe("b");
    expect(table.child(1).child(0).type.name).toBe("tableCell");
    expect(table.child(1).textContent).toBe("");
    // A line to keep typing on below it, and the caret in the first body cell.
    expect(next.doc.child(1).type.name).toBe("paragraph");
    const $c = next.selection.$from;
    expect($c.node($c.depth - 1).type.name).toBe("tableCell");
    expect($c.node($c.depth - 2)).toBe(table.child(1));
  });

  test("v0_34 Enter elsewhere, or with no table in the schema, is a normal Enter", () => {
    expect(apply(stateOf([p("| a | b |")], inBlock(0, 3)), textToTable).handled).toBe(false);
    expect(apply(stateOf([p("just text")], inBlock(0, 9)), textToTable).handled).toBe(false);
    // Formatting or an inline node on the line: declined, so nothing is flattened or lost.
    const bold: JSONContent = {
      type: "paragraph",
      content: [
        { type: "text", text: "| " },
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        { type: "text", text: " | b |" },
      ],
    };
    expect(apply(stateOf([bold], inBlock(0, 9)), textToTable).handled).toBe(false);
    const withBreak: JSONContent = {
      type: "paragraph",
      content: [{ type: "text", text: "| a |" }, { type: "hardBreak" }, { type: "text", text: " b |" }],
    };
    expect(apply(stateOf([withBreak], inBlock(0, 10)), textToTable).handled).toBe(false);
    const card = stateOf([p("| a | b |")], inBlock(0, 9), cardSchema);
    expect(apply(card, textToTable).handled).toBe(false);
  });
});

describe("v0_34 images are selected before they are deleted", () => {
  test("v0_34 Backspace at the start of the line below an image selects the image", () => {
    const state = stateOf([img, p("after")], inBlock(1));
    const { handled, next } = apply(state, selectAtomBefore);
    expect(handled).toBe(true);
    expect(next.selection).toBeInstanceOf(NodeSelection);
    expect((next.selection as NodeSelection).node.type.name).toBe("image");
    // Nothing was deleted by the first press.
    expect(next.doc.childCount).toBe(2);
  });

  test("v0_34 the same on an empty line below an image", () => {
    const { handled, next } = apply(stateOf([img, p()], inBlock(1)), selectAtomBefore);
    expect(handled).toBe(true);
    expect(next.doc.childCount).toBe(2);
  });

  test("v0_34 Delete at the end of the line above an image selects it", () => {
    const { handled, next } = apply(stateOf([p("before"), img], inBlock(0, 6)), selectAtomAfter);
    expect(handled).toBe(true);
    expect((next.selection as NodeSelection).node.type.name).toBe("image");
  });

  test("v0_34 Backspace mid-line or below a paragraph is left alone", () => {
    expect(apply(stateOf([img, p("after")], inBlock(1, 2)), selectAtomBefore).handled).toBe(false);
    expect(apply(stateOf([p("x"), p("after")], inBlock(1)), selectAtomBefore).handled).toBe(false);
  });
});
