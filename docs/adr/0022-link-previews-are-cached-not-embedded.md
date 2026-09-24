# 0022 — A link preview is locally cached content, not an embed

**Status:** accepted (2026-07-27). **Amended by [ADR-0039](0039-a-preview-is-fetched-from-the-desktops-position.md)** (v0.24.11): a preview is fetched only from an address the requester could itself have reached, on every redirect hop. This ADR settled how a preview is rendered, not who supplies the URL. *(Pointer added 2026-09-24.)* Reserved by [ADR-0020](0020-custom-canvas-is-an-object.md)'s phase (v0.17 sub-phase (c)) and written when that sub-phase was built. Extends [ADR-0001](0001-canvas-is-the-atomicity-boundary.md) (a preview is not a new Object) and is constrained by [ADR-0009](0009-laptop-only-backend-for-v1.md)'s local-first posture.

## Context

A pasted URL becomes a Bookmark Object whose card shows the raw URL and nothing else. A wall of `https://…` strings is close to unreadable, and this was already flagged as future work in v0.3's plan §7 — it just never had a decision behind it.

The obvious implementation is the one every other tool ships: render the link in an `<iframe>`, live. That is what "embed" usually means, and it is the option this ADR exists to reject.

Three things constrain the answer:

- **The app is local-first** (ADR-0009). It works with the network off; nothing about a Vault's contents depends on a remote service being up. A card that renders only when online would be the first thing in the app that doesn't.
- **A Tauri webview runs with the app's privileges.** Widening the CSP to admit third-party frames admits third-party JavaScript into the same process that holds an unencrypted SQLite Vault. That is a change to the app's security posture, not a UI feature.
- **Previews must not become a new kind of thing.** ADR-0001's failure mode — a surface whose contents nothing else can see — applies to any new "preview" entity with its own storage and lifecycle.

## Decision

**A link preview is fetched once, stored locally, and rendered from local storage forever after. It is never a live remote resource.**

Concretely: the `fetch_link_preview` job requests the URL once, reads `og:title`/`og:image` out of the response head, writes the title to `objects.ai_title`, and downloads the image into a real `attachments` row. Clicking the card still hands the URL to the system browser (`openUrl`) — the app never renders the page itself.

### No iframes, now or by accident

A live embed would mean third-party JS in-process, a widened CSP, an outbound request on every render (so the site learns how often you look at your own notes), and a blank card offline. Each of those is individually disqualifying against the constraints above. Opt-in inline playback behind a Settings toggle defaulting off is **deferred, not rejected** — it is a separate decision with a separate threat model, recorded as a row in `docs/plans/v1.0-polish.md`.

### A preview introduces no new entity

It reuses what exists: the title is an existing column, the thumbnail is an ordinary `attachments` row, and the card is an ordinary Bookmark Object. Nothing about a preview needs a table, a type, or a lifecycle of its own — so it inherits Trash, purge (`purge_one` already deletes an Object's attachment files), backup, and sync for free. If a future preview needs a field that doesn't exist (`og:description`, `og:site_name`), the answer is `object_ext_bookmark`, following the `object_ext_task`/`object_ext_contact`/`object_ext_canvas` pattern — **not** a repurposed column. `objects.content` is specifically not available for this: for a Bookmark it holds the URL, which is load-bearing for `openUrl`.

### The title goes to `ai_title`, never `title`

`title` is the user-owned field, `ai_title` the machine-owned one, and everything in the app reads `title ?? ai_title`. Writing a fetched title into `title` would permanently mask a rename — the exact bug v0.16.1 spent an interstitial release fixing for voice memos, where a machine-written placeholder title hid every AI-generated title behind it forever. A preview refresh therefore updates the thumbnail and `ai_title` and leaves a user's rename alone.

### Automatic by default, with a switch and a manual path

Every other Object type enriches itself without being asked (image → caption, note → title_summary, voice memo → title_summary). A bookmark requiring a right-click would be the odd one out, and in practice most cards would stay bare. So the fetch is enqueued automatically on paste.

But it is also the app's only **outbound** network request that isn't a download the user explicitly started, which is worth a switch rather than a constant: `config.json`'s `fetchLinkPreviews`, default `true`. The switch gates the **drain**, not the enqueue — jobs queued while it is off stay pending and run the first time it is on, so flipping it after pasting a batch of links previews all of them. A per-card "Fetch / Refresh preview" menu entry exists regardless, as the retry path, the refresh path, and the only way in with the switch off.

## Consequences

- **A bookmark card is readable offline, permanently.** The thumbnail is a file in the Vault, so it survives the site going down, changing its OG tags, or the machine being offline. It also gets backed up and restored with everything else, and purged with the Object.
- **Previews go stale, deliberately.** A cached preview is a snapshot of the page when you saved it, not a live view. Refresh is manual and explicit. For a personal knowledge Vault this is arguably the *correct* semantics — what you saved is what you meant to save — but it is a behaviour difference from a browser bookmark bar, and it will look like a bug the first time a site redesigns.
- **Thumbnails cost Vault disk.** Capped at 5MB per image, one per bookmark, replaced (not stacked) on refresh.
- **Fetching leaks that you saved the link, at save time.** One request, from the desktop's own IP, with an honest user agent. Sites that block unrecognised agents will 403 and the card keeps its URL — an accepted failure, not something to defeat by impersonating a browser.
- **The HTML parsing is deliberately not a parser.** Open Graph tags live in `<head>`, so the implementation reads the first 64KB and scans `<meta>` tags rather than adding a DOM dependency. It is wrong on adversarially-shaped HTML and that is acceptable: the cost of being wrong is a missing thumbnail. The parsing half is pure and unit-tested; only the fetch touches the network.
