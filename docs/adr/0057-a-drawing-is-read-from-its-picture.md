# 0057 — A drawing is read from its picture, and the words join the text space

**Status:** accepted (2026-12-07, the user's decisions on
`docs/plans/v0.39-drawings-are-read-not-their-coordinates.md`); built 2026-12-08 in phase v0.39,
not merged, device checks pending. Builds on [ADR-0008](0008-ai-layer-architecture.md) (the AI layer and its
two vector spaces) and [ADR-0010](0010-tauri-with-thin-rust-core.md) (a Canvas Drawing's
`content` is Excalidraw scene JSON).

## Context

Since v0.5, Objects that aren't text join the text space through words: an image's caption and a
PDF's extracted text are stored in `content` and embedded with EmbeddingGemma (v0.5 D4). Canvas
Drawings were put in the same arm of `embed_input_for`, but a drawing's `content` is the
Excalidraw element array, not words. So every drawing was embedded, indexed for search and
summarised from coordinates, and one large drawing overflowed llama-server's 2048-token batch
and failed permanently (2026-12-06).

A drawing has three kinds of meaning: text typed into it (exact, in the JSON), words written
with the pen (only visible as strokes), and what it depicts (only visible as a picture).

## Decision

**A drawing's text-space input is its title, its typed text, and a reading of its picture:**
the words the captioning model can read in it and a short description of what it shows. The
scene JSON never reaches an embedding, the FTS index or a summary.

- **The picture is described in words, then the words are embedded** with the text model, as
  image captions already are. Embedding the picture with an image-and-text model was rejected:
  its vectors can't be compared with EmbeddingGemma's, so a drawing couldn't share a Sync box or
  an Insight with notes. SigLIP2's image space stays for images only.
- **Pen-written words are read by the same captioning model**, asked separately for words and
  for a description. No handwriting-recognition engine is added; Windows' stroke-based
  recognition may be added later if readings prove poor.
- **A drawing is re-read only when its shape changes**, measured by a fingerprint of its live
  elements relative to their own bounding box, rounded to a grid, with bookkeeping fields
  ignored. The picture's bytes are not compared: a fractional move changes anti-aliasing
  without changing the drawing.
- **The picture is rendered by the desktop frontend** (Excalidraw's export) and kept as an
  ordinary attachment of the drawing, marked by the fingerprint it was made from; its reading
  is that attachment's `extracted_text`. It is rendered when the user leaves the drawing editor,
  and at startup for drawings not yet read; it is kept after reading.
- **The reading is shown to the user**, read-only, on the desktop.
- **Photos dropped into a drawing are attachments too**, one per Excalidraw `fileId`, never
  base64 inside `content`, so a drawing's saved data stays small whatever it holds. Before this,
  Excalidraw's `files` were never saved, and a photo was lost on reload.
- **A photo is stored before it is placed** (user, 2026-12-08). Tesseract handles drop, paste and
  the image tool: the file is stored as the drawing's attachment first, and the `image` element is
  added only afterwards, with that `fileId`. A photo therefore can't be on the canvas without its
  stored file, and leaving or quitting never has to guess whether an import is still running. A
  failed store shows a toast and leaves the drawing unchanged.

## Consequences

- Drawings re-embed once after the change, and their AI summaries are re-run once.
- A drawing changed or created when the desktop app's window never opened it (none today: only
  the desktop draws) waits for the startup render pass.
- Reading quality is the captioning model's (SmolVLM2 2.2B): typed text is exact, neat
  handwriting mostly read, messy handwriting and loose sketches partly. A search for an
  unlabeled sketch works only as well as its description names the subject.
- The captioning slot now runs for drawings as well as images, and its download becomes useful
  to people who only draw.
