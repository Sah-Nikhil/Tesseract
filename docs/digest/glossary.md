# Glossary — one line each

Condensed from `CONTEXT.md`, which is canonical and also lists the *avoid* synonyms for
each term. Use these words exactly; several of them resolve real ambiguities.

Extended 2026-09-15 with the three terms this page had missed — **Transcription Queue**
(v0.26) and **Sync Report** / **Connected** (v0.27). Re-read against `CONTEXT.md` on
2026-09-24, which also corrected `CONTEXT.md` itself where it had drifted from ADR-0035 and
ADR-0024: un-filing now removes a Collection Tag, and File as Collection files rather than
pins.

## The things

| Term | Is |
|---|---|
| **Vault** | One user's entire data space. One per person, never shared, never split into two. |
| **Object** | A first-class item in the graph — tags, backlinks, relationships, AI title and summary, dates, source, attachments. Only things placed *directly* on a Canvas are Objects. |
| **Object Type** | A fixed, code-defined set of 15 (Note, Voice Memo, PDF, Image, Video, Bookmark, Website, Canvas Drawing, Task, Project, Contact, Idea, Code Snippet, Research Paper, Custom Canvas). Not user-extensible. |
| **Note** | An Object: a rich-text document. An image *inside* a note's body is note content, not an Object. |
| **Content Format** | How one Note's body is stored — Tiptap JSON (default) or markdown. Chosen at creation, never changed. |
| **Canvas** | An infinite spatial surface that is a bulletin board for Objects, **not** a drawing tool. Two kinds: the Inbox, and Custom Canvases. |
| **Inbox** | The one Sync-managed Canvas. Everything captured lands here. You are never asked where to put something. |
| **Custom Canvas** | A named Canvas that is itself an Object, hosted on the Inbox (or one level deeper). Real Objects on it; **Sync never touches it**. |
| **Tag** | An atomic label. An Object carries many. |
| **Collection** | A named grouping of Objects, usually by shared Tags. The single concept behind "category", "folder" and "collection". |
| **Primary Collection** | The *one* Collection an Object is spatially placed under. It may belong to many; it is drawn under one. Chosen by the user's Filing, else by a Tag the user wrote that names a Collection, else by similarity (ADR-0035). |
| **Relationship** | A typed edge: `relatedTo`, `partOf`, `blocks`, `duplicateOf`, `mentions`. A backlink is the reverse view of one, not a separate thing. Made by a wikilink or the link picker; connector arrows are planned (v0.17.1), not built. |
| **Device** | One approved phone holding its own credential. Revocable individually, from either side since v0.30.3 — the UI verb is **Disconnect**, and it means exactly revoke. A revoked Device stays listed while there is room under the device limit, because the list's job is to explain a phone that stopped syncing. |
| **Sync Report** | What a Device last *said about itself* — when it last ran, whether that run was clean, how much it still has to send. Only the phone can know any of it (v0.27, ADR-0042). |
| **Connected** | The phone is holding a channel open to the desktop **right now**, and it is the only condition under which the desktop can ask it to sync. Not the same as **last-seen**, which records only that the phone spoke, at most once a minute, and cannot tell a pull from a health probe. A Device that has never reported is *unknown*, deliberately not *failing*. |
| **Pairing Code** | The 16 random bytes in the QR. In memory only, 120s, single-use, dead after 5 wrong attempts. **It grants nothing** — an Approve on the desktop mints the token. Never call it a token. |

## The claims a user makes (Sync must respect all three)

| Term | Means |
|---|---|
| **Pinning** | *Sync, leave this Object completely alone* — never re-file, re-arrange or propose tags. The strongest claim, and the Pin control is the only thing that makes it. |
| **Filing** | The user choosing an Object's Primary Collection by hand. Sync will not re-file it — and that is **all** Filing stops: it still feeds centroids and still gets tag suggestions. Taking it out of the Collection **releases it back to Sync**. |
| **Tag opt-out** | The record that a user removed one Tag from one Object, so Sync never re-applies it. Re-adding the tag by hand lifts it. |
| **Placement** | Where an Object sits *inside* its box, as opposed to which box. A box grids and resizes itself; **pinning a card in a box is what claims its spot**. |
| **Collection Tag** | The Tag stamped on an Object, named after the Collection it was Filed into. **A plain Tag with nothing marking it special** — that is the design. Not a fourth claim; you may delete it like any tag. Taking the Object out of the Collection removes that one stamp (ADR-0035). |
| **Quick Open** | A user-ordered shelf of Collections in the Folder view. About **access**, not data — Sync neither reads nor respects it. Never call it "pinned folder". |
| **Locking** (a box) | The user saying *I arrange this one*. A locked Canvas box is never laid out unprompted — but still accepts new members, still lets a card be dragged inside it, still moves, and is still tidied on request. Scoped to a Collection and invisible to Sync, like Quick Open. Never call it "pinned" (ADR-0038). |

## The processes

| Term | Does |
|---|---|
| **Sync** | Explicit, user-triggered. The **only** thing that mutates an Object's Primary Collection or Tags. Skips Pinned Objects entirely; skips only the *Collection* of a Filed one. |
| **Insights** | Continuous, background. Finds duplicates, near-duplicates, relationships, duplicate tags. **Only ever suggests** — the user approves or dismisses. The Insights *screen* also carries a **Background work** panel (v0.30, ADR-0045) saying why the feed is empty; a job there is never an Insight. |
| **Obsidian Import** | A one-time bulk copy of an external vault. Not live, not two-way; running it twice duplicates. Unrelated to Sync despite the word. |
| **Import Review** | The Insight where you confirm the folder→Collection placement an import proposed. Approving Files the batch; it does not Pin it. |
| **Trash** | The 15-day state a deleted Object enters keeping everything. Only Objects have one — deleting a Collection or Tag is a vocabulary operation. |
| **Purge** | Permanent removal after 15 days. The only irreversible operation in the Vault. |
| **Transcription Queue** | The phone's own backlog of voice memos waiting to be transcribed and drafted, **on the phone, by the phone** (v0.26, ADR-0041). Worked strictly one at a time, because the two models are 574MB and 1.83GB and only one may be resident; keeps running with the screen off; order is capture order until a person drags something, which pins that row permanently. A failed entry leaves the automatic queue and waits for an explicit retry. Never call it a job queue — that is the desktop's `sync_jobs`, a different thing on a different machine, and the two never exchange entries. Since v0.28 the desktop may transcribe a memo itself, in its own queue, by an age rule (ADR-0043); the explicit hand-off is v0.29, unbuilt. |
| **Tombstone** | An id and a purge time, nothing else, so the other device can apply the same deletion. Without it a purged Object reappears from an offline phone. |

## The surfaces

| Term | Is |
|---|---|
| **Capture Stream** | Mobile's chat-shaped rendering of the Inbox flow. Each bubble is a live view of a real Object — they are not messages. |
| **Deletion Marker** | The trace a deleted capture leaves in the Stream: icon plus "Deleted on desktop". Carries no title, no content, no action. Distinguishes *deleted* from *never arrived*. |
| **Timeline** | Date-bucketed browsing (Today / Yesterday / This Week / by year), with the same filters as everywhere else. |
| **Search Results Canvas** | An ephemeral dashed-border Canvas of the top 50 matches. Fully interactive, never persisted. |
| **File as Collection** | The save action on that Canvas — turns the included results into a real Collection, open to future Sync growth. |
| **Search History** | A log of past query strings. Not results, not layout. |

## Two structural rules people get wrong

- **Canvases nest; Collections do not.** Inbox → Custom Canvas → Custom Canvas, no deeper.
  A "subfolder" is a Tag-filtered view of a Collection, never a second hierarchy.
- **A Folder and a Canvas box are two renderings of the same Collection**, not two things.
