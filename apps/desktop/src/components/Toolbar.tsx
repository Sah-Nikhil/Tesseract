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

import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

// One entry per formatting toggle: `key` is the ToggleGroup value, `active` reads
// live editor state, `run` dispatches the command. Grouping mirrors the old
// separator layout (marks · headings · lists · blocks).
type Item = { key: string; title: string; icon: ReactNode; active: boolean; run: () => void };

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

  const groups: Item[][] = [
    [
      { key: "bold", title: "Bold", icon: <Bold size={15} />, active: s.bold, run: () => chain().toggleBold().run() },
      { key: "italic", title: "Italic", icon: <Italic size={15} />, active: s.italic, run: () => chain().toggleItalic().run() },
      { key: "underline", title: "Underline", icon: <Underline size={15} />, active: s.underline, run: () => chain().toggleUnderline().run() },
      { key: "strike", title: "Strikethrough", icon: <Strikethrough size={15} />, active: s.strike, run: () => chain().toggleStrike().run() },
    ],
    [
      { key: "h1", title: "Heading 1", icon: <Heading1 size={15} />, active: s.h1, run: () => chain().toggleHeading({ level: 1 }).run() },
      { key: "h2", title: "Heading 2", icon: <Heading2 size={15} />, active: s.h2, run: () => chain().toggleHeading({ level: 2 }).run() },
      { key: "h3", title: "Heading 3", icon: <Heading3 size={15} />, active: s.h3, run: () => chain().toggleHeading({ level: 3 }).run() },
    ],
    [
      { key: "bullet", title: "Bullet list", icon: <List size={15} />, active: s.bullet, run: () => chain().toggleBulletList().run() },
      { key: "ordered", title: "Numbered list", icon: <ListOrdered size={15} />, active: s.ordered, run: () => chain().toggleOrderedList().run() },
      { key: "task", title: "Checklist", icon: <ListTodo size={15} />, active: s.task, run: () => chain().toggleTaskList().run() },
    ],
    [
      { key: "quote", title: "Blockquote", icon: <TextQuote size={15} />, active: s.quote, run: () => chain().toggleBlockquote().run() },
      { key: "code", title: "Code block", icon: <Code size={15} />, active: s.code, run: () => chain().toggleCodeBlock().run() },
    ],
  ];

  // Controlled ToggleGroup: `value` is the group's active keys; on change we diff
  // against it to find the one item the user clicked, then run its command. The
  // editor is the source of truth, so we never let ToggleGroup hold its own state.
  const renderGroup = (items: Item[]) => {
    const value = items.filter((it) => it.active).map((it) => it.key);
    const onValueChange = (next: string[]) => {
      const toggled = items.find((it) => value.includes(it.key) !== next.includes(it.key));
      toggled?.run();
    };
    return (
      <ToggleGroup
        type="multiple"
        size="sm"
        spacing={0.5}
        value={value}
        onValueChange={onValueChange}
      >
        {items.map((it) => (
          <ToggleGroupItem
            key={it.key}
            value={it.key}
            title={it.title}
            aria-label={it.title}
            className="text-foreground/75"
            onMouseDown={(e) => e.preventDefault()}
          >
            {it.icon}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    );
  };

  return (
    <div className="tt-toolbar">
      {renderGroup(groups[0])}
      <span className="sep" />
      {renderGroup(groups[1])}
      <span className="sep" />
      {renderGroup(groups[2])}
      <span className="sep" />
      {renderGroup(groups[3])}
      <span className="sep" />
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-foreground/75"
        title="Insert 3×3 table"
        aria-label="Insert 3×3 table"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      >
        <Table size={15} />
      </Button>
      {s.inTable && (
        <>
          <Button variant="ghost" size="sm" title="Add row" onMouseDown={(e) => e.preventDefault()} onClick={() => chain().addRowAfter().run()}>+Row</Button>
          <Button variant="ghost" size="sm" title="Add column" onMouseDown={(e) => e.preventDefault()} onClick={() => chain().addColumnAfter().run()}>+Col</Button>
          <Button variant="ghost" size="sm" title="Delete row" onMouseDown={(e) => e.preventDefault()} onClick={() => chain().deleteRow().run()}>−Row</Button>
          <Button variant="ghost" size="sm" title="Delete column" onMouseDown={(e) => e.preventDefault()} onClick={() => chain().deleteColumn().run()}>−Col</Button>
          <Button variant="ghost" size="sm" title="Delete table" onMouseDown={(e) => e.preventDefault()} onClick={() => chain().deleteTable().run()}>Delete</Button>
        </>
      )}
    </div>
  );
}
