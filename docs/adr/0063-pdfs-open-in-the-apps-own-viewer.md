# 0063 — PDFs open in the app's own viewer, and untrusted files stay locked down

**Status:** accepted (2026-12-26, the user's decisions on
[v0.44](../plans/v0.44-pdfs-and-videos-inside.md)); not built. Builds on
[ADR-0010](0010-tauri-with-thin-rust-core.md).

## Context

A PDF or video on the desktop opens in the computer's own program. The user wants to read PDFs inside
Tesseract. Two ways exist: the PDF viewer built into the web view, or our own page on Mozilla's PDF.js.

The built-in viewer is less work. It brings its own toolbar and look, is a different program on Windows and
on a Mac, and has no documented way to tell the app which page is showing or to drive its search.

A PDF can come from another app or from the phone. The desktop window it would be shown in can call every
Tauri command the app has.

## Decision

- **PDFs are shown by our own page, built on PDF.js** (`pdfjs-dist`, Apache-2.0, pinned to one exact version,
  the legacy build on every system). It is loaded only when a PDF opens.
- **Videos play in the web view's own player**, with our controls. One it can't play is offered to the
  computer's program.
- **The computer's program stays one click away**, and is where forms, signing, printing and editing happen.
- **A PDF is read-only and runs nothing.** Document scripting, XFA forms and annotation editing stay off. Only
  `http`, `https` and `mailto` links open, outside the app. Before the first PDF is shown, the window gets a content
  security policy and may not navigate away from the app.
- **The page asks for a file by Object id, never by path.** Rust checks each request as `open_attachment` does:
  the Object's first attachment, inside the Vault, of an allowed kind, and still
  the same file that was opened. A video's checked path is handed back,
  because the player needs an address.
- **Pages keep their own colours**, softened in the dark theme. Dark pages are the user's choice, because PDF.js
  recolours photos and scans with the text.
- **Where you stopped reading is kept on this computer** (`localStorage`), not in the Vault. It is a
  convenience: it isn't backed up and never reaches the phone.

## Consequences

- The app grows by about 3 to 6 MB, and PDF.js needs updating when Mozilla publishes a security fix.
- Its fonts, character maps and decoders have licences of their own, listed in Third-party licences.
- Reading position doesn't follow the Vault to another computer. Highlights would need a place in the Vault and
  a decision of their own.
- A scan without a text layer can be read but not searched.
- An old macOS web view may not run PDF.js. There the page offers the computer's program instead.
