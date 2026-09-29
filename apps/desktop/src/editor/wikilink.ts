import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer, ReactRenderer } from "@tiptap/react";
import Suggestion from "@tiptap/suggestion";
import type { TesseractObject } from "@tesseract/shared";
import { searchObjects, objectLabel } from "../lib/search";
import WikilinkChip from "./WikilinkChip";
import WikilinkSuggestionList, {
  type WikilinkSuggestionListRef,
} from "./WikilinkSuggestionList";

export interface WikilinkExtensionOptions {
  // Live accessor rather than a snapshot — NoteEditor keeps a ref updated as the
  // object list refetches, so `[[` always searches current data (D1/§5.2).
  getObjects: () => TesseractObject[];
  onNavigate: (object: TesseractObject) => void;
  excludeId?: string;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    wikilink: {
      insertWikilink: (attrs: { objectId: string; label: string }) => ReturnType;
    };
  }
}

// D1: a resolved inline atom node `{ objectId, label }`, not a regex over `[[...]]`
// text — survives title renames (D3) and makes save-time reconciliation exact (D2).
export const Wikilink = Node.create<WikilinkExtensionOptions>({
  name: "wikilink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return {
      getObjects: () => [],
      onNavigate: () => {},
      excludeId: undefined,
    };
  },

  addAttributes() {
    return {
      objectId: { default: null },
      label: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-wikilink]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-wikilink": "" }),
      (HTMLAttributes.label as string) ?? "",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(WikilinkChip);
  },

  addCommands() {
    return {
      insertWikilink:
        (attrs) =>
        ({ chain }) =>
          chain().insertContent({ type: this.name, attrs }).run(),
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      Suggestion<TesseractObject, TesseractObject>({
        editor: this.editor,
        char: "[[",
        // v0.31.1: titles are several words. Without this the popup closed at the
        // first space, so "[[Wiki t" found nothing and only one-word queries worked.
        allowSpaces: true,
        items: ({ query }) =>
          searchObjects(options.getObjects(), query, {
            excludeId: options.excludeId,
            limit: 8,
          }),
        command: ({ editor, range, props: object }) => {
          editor
            .chain()
            .focus()
            .insertContentAt(range, {
              type: "wikilink",
              attrs: { objectId: object.id, label: objectLabel(object) },
            })
            .run();
        },
        render: () => {
          let component: ReactRenderer<WikilinkSuggestionListRef> | null = null;
          let unmount: (() => void) | null = null;

          return {
            onStart: (props) => {
              component = new ReactRenderer(WikilinkSuggestionList, {
                props,
                editor: props.editor,
              });
              unmount = props.mount(component.element);
            },
            onUpdate: (props) => {
              component?.updateProps(props);
            },
            onKeyDown: (props) => {
              if (props.event.key === "Escape") {
                unmount?.();
                return true;
              }
              return component?.ref?.onKeyDown(props) ?? false;
            },
            onExit: () => {
              unmount?.();
              component?.destroy();
              component = null;
              unmount = null;
            },
          };
        },
      }),
    ];
  },
});
