# Canvas, not Note, is the atomicity boundary for Objects

Objects — independently tagged, related, AI-summarized, and movable by Sync — exist only for things placed directly on a Canvas (including a Note itself). Content embedded inside a Note's body (inline images, drawings, tables) is part of that Note's content, not an independent Object, mirroring Apple Notes. We chose this over "every embed is its own Object" because that would let Sync silently pull an image out of a note's body into its own category, breaking the "1:1 Apple Notes" behavior the note editor is required to have.

## Consequences

Embedded images inside a Note still get OCR/captioning so the parent Note is searchable by their contents, but they never appear independently in search results, Collections, or the graph. If a user drags that same image onto a Canvas instead, it becomes a first-class Object at that point.
