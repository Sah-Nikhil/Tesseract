// v0.13, ADR-0016: markdown <-> Tiptap JSON codec for 'markdown'-format notes.
// Pure (no Tauri APIs, no React) — NoteEditor.tsx wires `resolveAttachment` to a
// live attachments lookup; tests stub it. Built on the official `@tiptap/markdown`
// package (D2): its `MarkdownManager` is a standalone parser/serializer over a
// Tiptap extension list, no live Editor/DOM required, so it runs fine in `bun test`.
//
// Coverage note (verified against the exact @tiptap/* v3 versions this repo pins —
// see apps/desktop/package.json): StarterKit's bundled marks/blocks, Link, and the
// GFM TaskList/TaskItem/Table extensions all ship their own `parseMarkdown`/
// `renderMarkdown` hooks already (@tiptap/extension-list under the hood), so no
// fallback to prosemirror-markdown/markdown-it was needed. The only gaps were the
// two Tesseract-specific micro-syntaxes below, closed with `.extend()`.
import {
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownParseResult,
  type MarkdownToken,
} from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import { EMPTY_DOC, type TiptapNode } from "./tiptap";

export type TiptapJSONDoc = TiptapNode;

const TSR_ATTACHMENT_PREFIX = "tsr-att://";

// D3: the exact micro-syntax the Rust importer's `rewrite_body` emits — must match
// byte-for-byte in both directions. Label may be empty; objectId never contains
// `|` or `]`.
const WIKILINK_RE = /^\[\[tsr:([^|\]]+)\|([^\]]*)\]\]/;

/**
 * Read a string field off a Markdown token.
 *
 * `MarkdownToken` (@tiptap/core) declares `[key: string]: any`, so every field a
 * tokenizer attaches — `objectId`, `label`, `href`, `title` — arrives as `any` and
 * was previously passed straight into `createNode` untyped. That is a real gap and
 * not just a lint complaint: `token.href ?? ""` produced `""` for a *missing* href
 * and `0`/`false`/an object for a malformed one, and nothing downstream would have
 * noticed. Widening to `unknown` first forces the typeof check that makes the
 * `string | undefined` return honest.
 */
function tokenString(token: MarkdownToken, key: string): string | undefined {
  const value: unknown = token[key];
  return typeof value === "string" ? value : undefined;
}

// Reused verbatim from src/editor/wikilink.ts's schema (name/attrs) — deliberately
// NOT importing that file, since it pulls in React node-view/Suggestion plumbing
// this headless manager never needs. Keep the two schemas in sync by hand.
function createWikilinkExtension() {
  return Node.create({
    name: "wikilink",
    group: "inline",
    inline: true,
    atom: true,
    addAttributes() {
      return {
        objectId: { default: null },
        label: { default: "" },
      };
    },
    markdownTokenizer: {
      name: "wikilink",
      level: "inline",
      start(src: string): number {
        return src.indexOf("[[tsr:");
      },
      tokenize(src: string): MarkdownToken | undefined {
        const m = WIKILINK_RE.exec(src);
        if (!m) return undefined;
        return { type: "wikilink", raw: m[0], objectId: m[1], label: m[2] };
      },
    },
    parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers): MarkdownParseResult {
      return helpers.createNode("wikilink", {
        objectId: tokenString(token, "objectId"),
        label: tokenString(token, "label"),
      });
    },
    renderMarkdown(node: JSONContent): string {
      const attrs = (node.attrs as { objectId?: string; label?: string } | undefined) ?? {};
      return `[[tsr:${attrs.objectId ?? ""}|${attrs.label ?? ""}]]`;
    },
  });
}

// Mirrors NoteEditor.tsx's `NoteImage` extension (same `data-attachment-id` attr),
// plus the tsr-att: <-> attachment-id codec (D12). `resolveAttachment` is a plain
// callback — the caller (NoteEditor) is responsible for wiring it to
// `convertFileSrc()` over the note's attachments; this file never touches Tauri.
function createImageExtension(resolveAttachment: (attachmentId: string) => string | null) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        "data-attachment-id": { default: null },
      };
    },
    parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers): MarkdownParseResult {
      const href = tokenString(token, "href") ?? "";
      if (href.startsWith(TSR_ATTACHMENT_PREFIX)) {
        const attachmentId = href.slice(TSR_ATTACHMENT_PREFIX.length);
        const resolved = resolveAttachment(attachmentId);
        if (resolved != null) {
          return helpers.createNode("image", {
            src: resolved,
            alt: token.text ?? null,
            "data-attachment-id": attachmentId,
          });
        }
        // Attachment missing: degrade to literal text rather than a broken image
        // node (D12/plan §2) — the raw markdown stays visible and re-serializes
        // unchanged (mark-escaped) rather than losing the reference entirely.
        return helpers.createTextNode(token.raw ?? `![${token.text ?? ""}](${href})`);
      }
      // Not one of ours (http(s) URL, relative path, ...) — same fallback
      // @tiptap/extension-image's own built-in parseMarkdown uses; not reachable
      // via `this.parent?.()` here (parseMarkdown isn't part of the "Extendable"
      // config surface Tiptap threads a `parent` chain through).
      return helpers.createNode("image", {
        src: href,
        title: tokenString(token, "title") ?? null,
        alt: tokenString(token, "text") ?? null,
      });
    },
    renderMarkdown(node: JSONContent): string {
      const attrs =
        (node.attrs as { "data-attachment-id"?: string | null; alt?: string; src?: string; title?: string } | undefined) ??
        {};
      const attachmentId = attrs["data-attachment-id"];
      if (attachmentId != null) {
        return `![${attrs.alt ?? ""}](${TSR_ATTACHMENT_PREFIX}${attachmentId})`;
      }
      const src = attrs.src ?? "";
      const alt = attrs.alt ?? "";
      return attrs.title ? `![${alt}](${src} "${attrs.title}")` : `![${alt}](${src})`;
    },
  });
}

// Exact node set NoteEditor.tsx configures (StarterKit's bundled Link/Bold/Italic/
// Strike/Code/CodeBlock/Heading/lists/blockquote/hr + TaskList/TaskItem + Table* +
// image + wikilink) — the codec must round-trip through this set, nothing more.
function buildExtensions(resolveAttachment: (attachmentId: string) => string | null) {
  return [
    StarterKit,
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    createImageExtension(resolveAttachment),
    createWikilinkExtension(),
  ];
}

function buildManager(resolveAttachment: (attachmentId: string) => string | null): MarkdownManager {
  return new MarkdownManager({ extensions: buildExtensions(resolveAttachment) });
}

export function markdownToDoc(
  md: string,
  resolveAttachment: (attachmentId: string) => string | null,
): TiptapJSONDoc {
  const manager = buildManager(resolveAttachment);
  const doc = manager.parse(md ?? "") as TiptapJSONDoc;
  // `manager.parse("")` (and whitespace-only input) returns `{type:"doc",
  // content:[]}` — an empty content array fails ProseMirror's doc schema
  // ("block+"), so `editor.commands.setContent()` would throw. Same empty-doc
  // shape the tiptap-format path already uses (tiptap.ts's EMPTY_DOC).
  if (!doc.content || doc.content.length === 0) return EMPTY_DOC;
  return doc;
}

export function docToMarkdown(doc: TiptapJSONDoc): string {
  // resolveAttachment is unused on the serialize path (renderMarkdown reads the
  // attachment id straight off the node's own attrs) — pass a no-op.
  const manager = buildManager(() => null);
  return manager.serialize(doc);
}
