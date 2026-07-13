import type { ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Strikethrough,
  Table,
  TextQuote,
  Underline,
} from "lucide-react";

export default function Toolbar({ editor }: { editor: Editor }) {
  // Subscribe to selection/state so active states re-render.
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      h1: e.isActive("heading", { level: 1 }),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      code: e.isActive("codeBlock"),
      inTable: e.isActive("table"),
    }),
  });

  const chain = () => editor.chain().focus();
  const btn = (label: ReactNode, active: boolean, on: () => void, title: string) => (
    <button
      type="button"
      className={active ? "active" : ""}
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
    >
      {label}
    </button>
  );

  return (
    <div className="tt-toolbar">
      {btn(<Bold size={15} />, s.bold, () => chain().toggleBold().run(), "Bold")}
      {btn(<Italic size={15} />, s.italic, () => chain().toggleItalic().run(), "Italic")}
      {btn(<Underline size={15} />, s.underline, () => chain().toggleUnderline().run(), "Underline")}
      {btn(<Strikethrough size={15} />, s.strike, () => chain().toggleStrike().run(), "Strikethrough")}
      <span className="sep" />
      {btn(<Heading1 size={15} />, s.h1, () => chain().toggleHeading({ level: 1 }).run(), "Heading 1")}
      {btn(<Heading2 size={15} />, s.h2, () => chain().toggleHeading({ level: 2 }).run(), "Heading 2")}
      {btn(<Heading3 size={15} />, s.h3, () => chain().toggleHeading({ level: 3 }).run(), "Heading 3")}
      <span className="sep" />
      {btn(<List size={15} />, s.bullet, () => chain().toggleBulletList().run(), "Bullet list")}
      {btn(<ListOrdered size={15} />, s.ordered, () => chain().toggleOrderedList().run(), "Numbered list")}
      {btn(<ListTodo size={15} />, s.task, () => chain().toggleTaskList().run(), "Checklist")}
      <span className="sep" />
      {btn(<TextQuote size={15} />, s.quote, () => chain().toggleBlockquote().run(), "Blockquote")}
      {btn(<Code size={15} />, s.code, () => chain().toggleCodeBlock().run(), "Code block")}
      <span className="sep" />
      {btn(
        <Table size={15} />,
        false,
        () =>
          chain()
            .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
            .run(),
        "Insert 3×3 table",
      )}
      {s.inTable && (
        <>
          {btn("+Row", false, () => chain().addRowAfter().run(), "Add row")}
          {btn("+Col", false, () => chain().addColumnAfter().run(), "Add column")}
          {btn("−Row", false, () => chain().deleteRow().run(), "Delete row")}
          {btn("−Col", false, () => chain().deleteColumn().run(), "Delete column")}
          {btn("⌫Tbl", false, () => chain().deleteTable().run(), "Delete table")}
        </>
      )}
    </div>
  );
}
