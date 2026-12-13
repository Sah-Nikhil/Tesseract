import { describe, expect, test } from "bun:test";
import { docToMarkdown, markdownToDoc, type TiptapJSONDoc } from "./markdown";

const noAttachments = (_id: string) => null;
const stubResolver = (id: string) => (id === "xyz" ? "file:///vault/att/xyz.png" : null);

// Round-trip helper: parse -> serialize -> re-parse should reproduce an
// equivalent doc (normalization like bullet-char/table-padding differences is
// fine — see IMPLEMENTATION_PLAN.md's v0.13 risk note on lossy exotic-markdown
// round-trips). Byte-identical markdown strings are NOT required.
function roundTrips(md: string, resolveAttachment = noAttachments) {
  const doc = markdownToDoc(md, resolveAttachment);
  const back = docToMarkdown(doc);
  const doc2 = markdownToDoc(back, resolveAttachment);
  expect(doc2).toEqual(doc);
  return { doc, back };
}

function textOf(doc: TiptapJSONDoc): string {
  const out: string[] = [];
  const walk = (n: TiptapJSONDoc) => {
    if (n.type === "text" && typeof n.text === "string") out.push(n.text);
    n.content?.forEach(walk);
  };
  walk(doc);
  return out.join("");
}

describe("v0_13 markdown codec", () => {
  test("v0_13 headings h1-h6 round-trip", () => {
    for (let level = 1; level <= 6; level++) {
      const md = `${"#".repeat(level)} Heading ${level}`;
      const { doc } = roundTrips(md);
      const heading = doc.content?.[0] as TiptapJSONDoc;
      expect(heading.type).toBe("heading");
      expect((heading.attrs as { level: number }).level).toBe(level);
    }
  });

  test("v0_13 bold/italic/strike/inline-code marks round-trip", () => {
    const { back } = roundTrips("Some **bold** and *italic* and ~~strike~~ and `code`.");
    expect(back).toContain("**bold**");
    expect(back).toContain("*italic*");
    expect(back).toContain("~~strike~~");
    expect(back).toContain("`code`");
  });

  test("v0_13 fenced code block round-trips with language", () => {
    const { doc, back } = roundTrips("```ts\nconst x = 1;\n```");
    const block = doc.content?.[0] as TiptapJSONDoc;
    expect(block.type).toBe("codeBlock");
    expect((block.attrs as { language: string }).language).toBe("ts");
    expect(back).toContain("const x = 1;");
  });

  test("v0_13 bullet and ordered lists round-trip", () => {
    const bullets = roundTrips("- one\n- two").doc;
    expect(bullets.content?.[0]?.type).toBe("bulletList");
    const ordered = roundTrips("1. one\n2. two").doc;
    expect(ordered.content?.[0]?.type).toBe("orderedList");
  });

  test("v0_13 GFM task list <-> TaskList/TaskItem nodes", () => {
    const { doc, back } = roundTrips("- [ ] todo\n- [x] done");
    const list = doc.content?.[0] as TiptapJSONDoc;
    expect(list.type).toBe("taskList");
    const items = list.content as TiptapJSONDoc[];
    expect(items.map((i) => (i.attrs as { checked: boolean }).checked)).toEqual([false, true]);
    expect(back).toContain("[ ] todo");
    expect(back).toContain("[x] done");
  });

  test("v0_13 GFM table <-> Table/TableRow/TableCell/TableHeader nodes", () => {
    const { doc, back } = roundTrips("| A | B |\n| --- | --- |\n| 1 | 2 |");
    const table = doc.content?.[0] as TiptapJSONDoc;
    expect(table.type).toBe("table");
    const rows = table.content as TiptapJSONDoc[];
    expect(rows[0].content?.[0]?.type).toBe("tableHeader");
    expect(rows[1].content?.[0]?.type).toBe("tableCell");
    expect(back).toContain("| A");
    expect(back).toContain("| 1");
  });

  test("v0_13 blockquote round-trips", () => {
    const { doc } = roundTrips("> a quote");
    expect(doc.content?.[0]?.type).toBe("blockquote");
  });

  test("v0_13 horizontal rule round-trips", () => {
    const { doc } = roundTrips("---");
    expect(doc.content?.[0]?.type).toBe("horizontalRule");
  });

  test("v0_13 plain markdown link round-trips", () => {
    const { back } = roundTrips("[a link](https://example.com)");
    expect(back).toBe("[a link](https://example.com)");
  });

  test("v0_13 [[tsr:id|label]] parses into a wikilink node with objectId/label attrs", () => {
    const doc = markdownToDoc("[[tsr:abc123|My Note]]", noAttachments);
    const para = doc.content?.[0] as TiptapJSONDoc;
    const node = para.content?.[0] as TiptapJSONDoc;
    expect(node.type).toBe("wikilink");
    expect(node.attrs).toEqual({ objectId: "abc123", label: "My Note" });
  });

  test("v0_13 wikilink node serializes back to [[tsr:id|label]] exactly", () => {
    const doc: TiptapJSONDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "wikilink", attrs: { objectId: "abc123", label: "My Note" } }],
        },
      ],
    };
    expect(docToMarkdown(doc)).toBe("[[tsr:abc123|My Note]]");
  });

  test("v0_13 plain [[Some Obsidian Link]] stays literal text, not a wikilink node", () => {
    const doc = markdownToDoc("plain [[Some Obsidian Link]] text", noAttachments);
    const para = doc.content?.[0] as TiptapJSONDoc;
    expect(para.content?.some((n) => n.type === "wikilink")).toBe(false);
    expect(textOf(doc)).toContain("[[Some Obsidian Link]]");
  });

  test("v0_13 ![alt](tsr-att://id) <-> image node with the attachment id attr", () => {
    const doc = markdownToDoc("![alt](tsr-att://xyz)", stubResolver);
    const image = doc.content?.[0] as TiptapJSONDoc;
    expect(image.type).toBe("image");
    expect(image.attrs).toMatchObject({
      src: "file:///vault/att/xyz.png",
      "data-attachment-id": "xyz",
    });
    expect(docToMarkdown(doc)).toBe("![alt](tsr-att://xyz)");
  });

  test("v0_13 regular (non tsr-att) image URLs pass through unchanged", () => {
    const doc = markdownToDoc("![alt](https://example.com/pic.png)", noAttachments);
    const image = doc.content?.[0] as TiptapJSONDoc;
    expect(image.type).toBe("image");
    expect((image.attrs as { src: string }).src).toBe("https://example.com/pic.png");
    expect((image.attrs as { "data-attachment-id": string | null })["data-attachment-id"]).toBeFalsy();
    expect(docToMarkdown(doc)).toBe("![alt](https://example.com/pic.png)");
  });

  test("v0_13 missing attachment degrades to literal text, not a crash or broken image", () => {
    const doc = markdownToDoc("![alt](tsr-att://missing)", noAttachments);
    expect(doc.content?.[0]?.type).not.toBe("image");
    expect(textOf(doc)).toBe("![alt](tsr-att://missing)");
    // Re-serializing must not throw and must keep the reference recognizable.
    expect(docToMarkdown(doc)).toContain("tsr-att://missing");
  });

  test("v0_13 unknown/exotic markdown (Obsidian callout) passes through unmangled as text in a blockquote", () => {
    const doc = markdownToDoc("> [!note]\nA callout body", noAttachments);
    expect(doc.content?.[0]?.type).toBe("blockquote");
    expect(textOf(doc)).toContain("[!note]");
    expect(textOf(doc)).toContain("A callout body");
  });

  test("v0_13 unknown fenced block (dataview query) passes through as a code block, raw text intact", () => {
    const { doc, back } = roundTrips("```dataview\nTABLE foo\n```");
    const block = doc.content?.[0] as TiptapJSONDoc;
    expect(block.type).toBe("codeBlock");
    expect(textOf(doc)).toBe("TABLE foo");
    expect(back).toContain("TABLE foo");
  });

  test("v0_13 markdownToDoc('') returns a valid empty doc, not an empty content array", () => {
    const doc = markdownToDoc("", noAttachments);
    expect(doc.type).toBe("doc");
    expect(doc.content?.length).toBeGreaterThan(0);
  });
});

// v0.34: what the new editor rules create must survive a markdown note's save and
// reload — a lettered list typed as `a. `, nested lists, and a table made from a
// `| a | b |` line (a header row plus an empty body row).
describe("v0_34 markdown codec", () => {
  test("v0_34 a lettered list keeps its letters through save and reload", () => {
    const { doc, back } = roundTrips("a. one\nb. two");
    const list = doc.content?.[0] as TiptapJSONDoc;
    expect(list.type).toBe("orderedList");
    expect((list.attrs as { type?: string }).type).toBe("a");
    expect(back).toContain("a. one");
    expect(back).toContain("b. two");
  });

  test("v0_34 the doc the a. input rule builds serializes as a lettered list", () => {
    const doc: TiptapJSONDoc = {
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { type: "a", start: 1 },
          content: [
            { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "first" }] }] },
            { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "second" }] }] },
          ],
        },
      ],
    };
    const md = docToMarkdown(doc);
    expect(md).toContain("a. first");
    expect(md).toContain("b. second");
    const again = markdownToDoc(md, noAttachments).content?.[0] as TiptapJSONDoc;
    expect((again.attrs as { type?: string }).type).toBe("a");
  });

  test("v0_34 nested bullet and numbered lists keep their nesting", () => {
    const { doc } = roundTrips("- top\n  - inner\n    - deepest\n\n1. one\n   1. one-one");
    const bullets = doc.content?.[0] as TiptapJSONDoc;
    expect(bullets.type).toBe("bulletList");
    const inner = bullets.content?.[0]?.content?.[1] as TiptapJSONDoc;
    expect(inner.type).toBe("bulletList");
    expect(inner.content?.[0]?.content?.[1]?.type).toBe("bulletList");
    const ordered = doc.content?.[1] as TiptapJSONDoc;
    expect(ordered.type).toBe("orderedList");
    expect(ordered.content?.[0]?.content?.[1]?.type).toBe("orderedList");
  });

  test("v0_34 a table made from | a | b | (empty body row) saves as GFM and reloads as a table", () => {
    const cell = (type: string, text?: string): TiptapJSONDoc => ({
      type,
      content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
    });
    const doc: TiptapJSONDoc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "a"), cell("tableHeader", "b")] },
            { type: "tableRow", content: [cell("tableCell", "1"), cell("tableCell")] },
          ],
        },
        { type: "paragraph" },
      ],
    };
    const md = docToMarkdown(doc);
    expect(md).toMatch(/\|\s*a\s*\|\s*b\s*\|/);
    expect(md).toMatch(/\|\s*-+\s*\|\s*-+\s*\|/);
    const table = markdownToDoc(md, noAttachments).content?.[0] as TiptapJSONDoc;
    expect(table.type).toBe("table");
    expect(table.content?.length).toBe(2);
    expect(table.content?.[0]?.content?.[0]?.type).toBe("tableHeader");
    expect(textOf(table)).toBe("ab1");
  });
});
