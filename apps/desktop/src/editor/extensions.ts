import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Placeholder from "@tiptap/extension-placeholder";
import type { AnyExtension } from "@tiptap/react";
import { LivePreview } from "./livePreview";

/**
 * v0.17: the extension set shared by the full Notes editor and the Custom
 * Canvas's inline note card (D6), extracted out of `NoteEditor.tsx` so the two
 * cannot drift into rendering the same stored document differently.
 *
 * Deliberately NOT the whole of `NoteEditor`'s list. Left behind there:
 *   - `Table*` and `NoteImage` — a 240px card is not where you edit a table or
 *     place an image; a document containing either still renders correctly, those
 *     nodes just aren't creatable inline.
 *   - `Wikilink` — its `[[` suggestion popup positions against the editor's own
 *     DOM rect, which is inside a CSS-transformed canvas here. Double-click opens
 *     the full editor, which is where wikilinking belongs.
 *
 * `TaskList`/`TaskItem` ARE included, and that is the ADR-0001 boundary made
 * concrete: a checklist typed inside a text card is Tiptap nodes in that Note's
 * body and creates NO Objects. A `＋ Todo` card next to it is a real `task`
 * Object. Same visual, different model — v0.17 D7.
 *
 * v0.34: `LivePreview` (heading/quote markers on the active line, Backspace lowering a
 * heading, `a. ` lettered lists) is in both, so a heading edits the same way on a
 * card as in Notes. Its `| a | b |` table rule is a no-op here: the card's schema has
 * no table node.
 */
export function inlineNoteExtensions(placeholder: string): AnyExtension[] {
  return [
    StarterKit,
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({ placeholder }),
    LivePreview,
  ];
}
