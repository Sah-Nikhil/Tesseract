# Tesseract

A personal knowledge system unifying note-taking, an infinite canvas, a bulletin board, a filing system, and a knowledge graph into a single "digital brain." Distributed as a product usable by many people, but each person's data and experience is entirely their own — there is no shared/collaborative workspace.

## Language

**Object**:
A first-class item in the Vault's knowledge graph — has tags, backlinks, relationships, an AI summary, an AI-generated title, created/modified dates, source, and attachments. Only things placed directly on a **Canvas** (including a **Note** itself) are Objects.
_Avoid_: Note, item, entity (when a more specific type applies)

**Relationship**:
A typed edge between two Objects in the knowledge graph. Types: `relatedTo` (default), `partOf`, `blocks`, `duplicateOf`, `mentions`. Created by a wikilink typed in a Note or an explicit "link to..." picker, both producing the same edge type. A connector arrow drawn on a Canvas is the planned third mechanism and will produce that same edge; it does not exist yet, because the overlay that would draw it is unbuilt (v0.17.1, ADR-0005's v0.6 revision). AI-inferred Relationships always land as an **Insight** requiring approval before becoming real; manually created Relationships are confirmed immediately.
_Avoid_: Link, connection, backlink (backlink is the reverse-direction view of a Relationship, not a distinct concept)

**Object Type**:
One of a fixed, code-defined set (Note, Voice Memo, PDF, Image, Video, Bookmark, Website, Canvas Drawing, Task, Project, Contact, Idea, Code Snippet, Research Paper, and — since v0.17 — **Custom Canvas**). Not user-extensible. Every Object Type shares the common base schema (Tags, backlinks, AI summary, AI-generated title, created/modified dates, source, attachments, relationships); a few types add their own type-specific fields (e.g. Task: status + due date; Contact: email/phone/handle; Project: a curated list of member Objects).

**Note**:
An Object type: a rich-text document in the Apple Notes mold. Content embedded inside a Note's body (inline images, drawings, tables) is part of the Note's content, not an independent Object.
_Avoid_: Document, page

**Content Format**:
<!-- (v0.13) -->
A per-Note choice of how that Note's body is stored and edited — Tiptap-JSON (default) or markdown. Both are edited through the same rich-text editor; the difference is purely storage and load/save mechanics, chosen once at creation and never changed afterward. Doesn't change what a Note *is*, only how its content is encoded (ADR-0016).
_Avoid_: File type, format (too generic — this is specifically the stored-content mechanic, not a document's export type)

**Canvas**:
A freeform, infinite spatial surface (Excalidraw-*like* — it resembles an infinite canvas with pan/zoom and free placement, but is a bulletin board for Objects, **not** a drawing tool). Every item placed directly on a Canvas — including a Note, image, drawing, or bookmark — is a first-class Object in its own right, independently tagged and movable by Sync. Actual sketching (shapes, freehand, text) is not done *on* the Canvas; it happens inside a **Canvas Drawing** Object, which is the one place the Excalidraw editor is used (ADR-0010 refinement). There are two kinds of Canvas: the **Inbox** (one per Vault, the only Sync-managed one) and a **Custom Canvas** (v0.17, any number, each hosted by an Object).

**Custom Canvas**:
<!-- (v0.17) -->
A named, user-created **Canvas** that is itself an **Object** (`custom_canvas`), hosted as a card on the **Inbox** or on another Custom Canvas (at most one level deeper). Everything on it is a real Object like anything on the Inbox — searchable, taggable, in the graph — but **Sync never touches it**: it neither moves what's on it nor grows an Inbox box because of it. Created and arranged by hand; it has no Collection boxes and no Sync button, because both are Inbox concepts (ADR-0020).
_Avoid_: Sub-canvas, board, page (it's a Canvas, one of two kinds — the other is the Inbox; "board" is how the Inbox is described visually, not a second concept)

**Inbox**:
The default Canvas that all newly captured or created content lands on before Sync organizes it. The user is never asked where to save something first.

**Tag**:
An atomic label attached to an Object. Multi-valued — an Object can carry many Tags at once.
_Avoid_: Category, label (when a more specific term applies)

**Collection**:
A named grouping of Objects, usually defined by one or more shared Tags — sometimes AI-inferred (e.g. "Formula 1"), sometimes user-defined. The single underlying concept behind what the user casually calls "categories," "folders," and "collections."
_Avoid_: Category, folder (these are views of a Collection, not separate concepts)

**Collection Tag**:
<!-- (v0.20.6, ADR-0031) -->
The Tag an Object receives, named after its **Collection**, when it is **Filed** there. It exists because a Collection is *defined by* shared Tags but was recorded only as a foreign key, so a filing decision was invisible to every Tag-shaped surface (FilterBar's Tag chip, the Tags tab, mobile) — the user had already said what the thing was and could not filter for it.
It is a **plain Tag with nothing marking it as special**, and that is the whole design: the instant it exists it is indistinguishable from one typed by hand, so rename, merge, delete, opt-out and the mobile pull all keep working without knowing about it. Consequently it is **not** a fourth claim beside **Pinning**, **Filing** and **Tag opt-out** — those are things **Sync** must respect; this is data the user may delete like any other Tag.
User Filing stamps it outright; **Sync**'s own filing must ask first, via a `collection_tag` **Insight**. A **Tag opt-out** outranks it, and — unlike typing the Tag by hand — a filing does not lift that opt-out. **Leaving the Collection removes it** (v0.21.4, ADR-0035, amending ADR-0031, which said the opposite): once a Tag the user wrote could file an Object, a stamp left behind would re-file the Object the user had just taken out. Moving from one Collection to another keeps both stamps.
_Avoid_: Folder tag, auto-tag, implicit tag (all imply a second class of Tag; there is only one kind)

**Quick Open**:
<!-- (v0.20) -->
A short, user-ordered shelf of **Collections** shown in the Folder view when nothing is open — the ones the user wants one click away, arranged by dragging. Membership and order are the user's alone; nothing infers them and nothing else reads them.
Quick Open is about **access**, not about the data. It is deliberately *not* a fourth sibling of **Pinning**, **Filing** and **Tag opt-out**: those are three claims a user makes about an **Object** and **Sync** must respect, and a fourth claim-word would read like a fifth thing Sync has to honour. Quick Open says nothing to Sync at all, and it is scoped to a Collection rather than an Object. Putting a Collection on the shelf changes no Object's Primary Collection, Tags or Placement.
_Avoid_: Favourite, starred, bookmarked, pinned folder (especially "pinned" — see **Pinning**, which means something much stronger and applies to Objects)

**Locking** (a box):
<!-- (v0.24.9, ADR-0038) -->
The user telling a **Canvas** box *I arrange this one*. A locked box is not laid out by the automatic pass — its cards keep their exact positions and it keeps its exact size through a **Sync** run, a **Filing**, a pin, a restore.
Like **Quick Open** it is scoped to a **Collection** and says nothing to **Sync**: a locked box's members are still re-filed, still tagged, still counted into centroids. Its audience is the layout engine alone, which is why it is not a fifth claim beside **Pinning**, **Filing** and **Tag opt-out**.
The line it draws is *who asked*, not *what changes*. Locked stops nothing the user does by hand: the box still accepts new members (it grows around them rather than re-flowing), a card dragged inside it stays where it was dropped, the box still moves when dragged — carrying its members with it — and **Tidy up** still arranges it on request, because a click now outranks a preference set earlier.
_Avoid_: pinned box, frozen, locked Collection (a Collection is not a box — a box is one **rendering** of one; and see **Pinning**, which applies to Objects and answers to Sync)

**Primary Collection**:
The one Collection an Object is spatially placed under when Sync renders the Canvas. An Object can belong to unlimited Collections (visible via Tags, Folders, search) but has exactly one Primary Collection for canvas placement. The user chooses it by **Filing**; otherwise Sync does, from a Tag the user wrote that names a Collection, and failing that as the strongest match (ADR-0035).

**Pinning**:
<!-- (rewritten v0.19.4, ADR-0024) -->
An explicit user action — the Pin item in a card's right-click menu, or the Inspector's Pin button — meaning *Sync, leave this Object alone entirely*: never re-file it, never re-arrange it, never propose Tags for it. It is the strongest claim a user can make about an Object, and it is deliberately the **only** thing that makes it: no other gesture pins.
_Note (v0.12):_ a voice memo's on-device draft tags (mobile molding, before the first sync reaches desktop) do not pin the Object — molding is part of *creating* the Object's first state, not a *user* re-editing an already-settled one.
_Avoid_: filed, held (see **Filing** and **Placement** — those are the weaker, more common claims; conflating them with Pinning is exactly the error ADR-0024 corrects)

**Filing**:
<!-- (v0.19.4, ADR-0024; extended v0.20.6, ADR-0031) -->
The user choosing an Object's **Primary Collection** by hand — dragging a card into a Canvas box, moving it in the Folder view, **File as Collection**, or approving an **Import Review**. Sync will not re-file a filed Object, and that is *all* Filing stops: the Object still contributes to Collection centroids, still receives Tag suggestions, and is still arranged by its box.
_v0.20.6:_ Filing also stamps the Collection's name onto the Object as a **Collection Tag**. That is a write to the Tag vocabulary, not a fifth claim on the Object. _v0.21.4 (ADR-0035):_ taking the Object out of the Collection removes that stamp again. This line used to say leaving did not undo it.
Filing is **not Pinning**. Until v0.19.4 it set the same flag, which meant dragging a card *out* of a box left it in no Collection and permanently invisible to Sync — the bug ADR-0024 exists to fix. Filing now follows the membership exactly: putting an Object in a Collection claims it, taking it out **releases it back to Sync**.
_Avoid_: pinning, placing (Pinning is the stronger separate claim; Placement is about position inside a box)

**Tag opt-out**:
<!-- (v0.19.4, ADR-0024) -->
The record that a user removed a specific Tag from a specific Object, so **Sync** never re-applies that Tag to that Object. Necessary because editing Tags no longer pins: without it, deleting an AI-applied Tag would simply invite the next Sync pass to put it back. Adding the same Tag again by hand lifts the opt-out. Scoped to one (Object, Tag) pair — removing a Tag from one Object says nothing about any other.

**Placement**:
<!-- (v0.19.1, ADR-0023; terminology updated v0.19.4, ADR-0024) -->
Where an Object sits *inside* the Canvas box it belongs to — as opposed to **Filing**'s question, *which* Collection it belongs to. A box arranges its members into a grid and resizes itself to fit them, automatically, on every add, removal, pin and Sync. Dropping a card in therefore **files** it and hands its position to the box.
**Pinning a card that is in a box is what claims its spot**: a pinned member is never re-arranged and the box sizes around it. Un-pinning hands it back to the grid; dragging it out drops the claim entirely. A plain drag inside the box makes no claim at all.
_Avoid_: placed, held, locked (as separate user-facing ideas — there is one control, Pin, whose meaning inside a box is "hold this here"). Note that a card's *membership* can be the user's without its position being the user's — that is the ordinary hand-filed card, `filed_by_user = 1, box_placed = 0`.

**Sync**:
The explicit, user-triggered process that re-scans the Inbox and Canvas, assigns Primary Collections to Objects whose Collection the user has not chosen, draws/labels Canvas boxes, and creates new Collections when it notices a cluster. The only process that mutates an Object's Primary Collection or Tags.
_Note (v0.19.4, ADR-0024):_ Sync skips an Object's Primary Collection if it is **Pinned** or **Filed**. It skips the Object entirely only if it is Pinned — a Filed Object still feeds centroids and still receives Tag suggestions.
_Avoid_: Organize, categorize (as a name for the process — use Sync)

**Insights** (aka Nudges):
A continuous/background process that watches the Vault for duplicates, near-duplicates, and cross-Object relationships, and surfaces suggestions in a feed ("these three ideas are duplicates," "these two Tags are the same Tag"). A Collection suggestion ("this voice memo belongs to Startup X") is a defined kind with no detector yet (v0.7 deferred it). Never mutates an Object itself — only Sync (or the user) does that. The user approves or dismisses each Insight.
_Avoid_: Suggestions (fine as a description, but "Insights" is the product name)
<!-- (v0.30, ADR-0045) -->
The **term** above is unchanged and is about suggestions only. The Insights **screen** additionally reports background work status, in a labelled **Background work** panel beside the feed — because an empty feed has two causes ("nothing to suggest" and "nothing processed yet") and the screen owed the reader which one applied. A job in that panel is not an Insight: it is never rendered as an approve/dismiss card and never counted in the pending-suggestion total.

**Obsidian Import**:
<!-- (v0.13) -->
A one-time bulk copy of an external Obsidian vault's notes, tags, folders, wikilinks, and image embeds into the current Vault as new Objects. Not a live sync and not two-way — the source vault is read once and left untouched; running it again against the same vault creates duplicates rather than reconciling.
_Avoid_: Sync, import sync (this has nothing to do with the mobile/desktop **Sync** mechanism — the shared word is coincidental)

**Import Review**:
 <!-- (v0.13) -->
The Insights-tab step where a user confirms — or defers to a later **Sync** pass to re-decide — the folder→Collection placement an **Obsidian Import** proposed for a batch of newly-imported Notes. Surfaced as one `import_placement` Insight per imported Collection per import batch, following the normal approve/dismiss Insight mechanism (ADR-0003): approving **files** the batch's Notes in place (v0.19.4: it does not Pin them — an imported Note is exactly the kind that benefits from Tag suggestions), dismissing leaves them unfiled but marks the batch reviewed.

**Capture Stream**:
Mobile's chat-styled rendering of the Inbox capture flow — a text/voice input bar plus a permanent scrollback of bubbles. Not a separate data concept: each bubble is a live view into a real Object, filtered to Objects created via this surface (so rendering fidelity is guaranteed — it never has to display a desktop-pasted PDF or Canvas drawing). An AI reply bubble following a capture is the same Sync outcome or Insight suggestion surfaced elsewhere in the app, not a special chat-only interaction. Functionally: Timeline, filtered to stream-of-origin, bubble-rendered, with an input bar attached.
_Avoid_: Chat, Inbox chat, messages (the bubbles are Objects, not messages)

**Transcription Queue**:
<!-- (v0.26, ADR-0041) -->
The phone's own backlog of voice memos waiting to be transcribed and drafted — on the phone, by the phone. Each entry is a real Object carrying a stage (transcribe or mold), an attempt count, and, when something went wrong, the reason it did. It is worked strictly one memo at a time, because the two models involved are 574 MB and 1.83 GB and only one of them may be resident; it keeps running with the screen off and the app backgrounded; and its order is the capture order until a person drags something, which pins that row's position permanently. A failed entry leaves the automatic queue and waits for an explicit retry.
_Note (v0.28, ADR-0043):_ the desktop may transcribe a memo itself, in its own job queue. ADR-0043's rule is that the desktop owns only what the phone provably cannot do; v0.28 approximates "provably" with an age rule, because the desktop cannot see the phone's queue. That is not an exchange between the two queues: nothing moves from one to the other. An explicit hand-off is v0.29, which is unbuilt.
_Avoid_: Job queue (that is the desktop's `sync_jobs`, a different thing on a different machine — the phone never sees it and the two never exchange entries), pipeline (fine in code for the transcribe→mold sequence itself; the Queue is the list of memos waiting to go through it), background task (Android's WorkManager idea, which this deliberately is not)

**Trash**:
<!-- (v0.8.5, ADR-0014) -->
The state an **Object** enters when deleted: it keeps everything — Collection, Tags, relationships, embeddings, Canvas position — and is simply excluded from every browsing view, for 15 days. Deletion is never immediate and never destructive; restoring is a plain undo that puts the Object back exactly as it was. Only Objects have a Trash: deleting a **Collection** or a Tag is a membership/vocabulary operation, not a deletion.
_Avoid_: Archive (nothing is filed away — a trashed Object is on a countdown), recycle bin, soft delete (an implementation word; the user-facing state is "in Trash")

**Purge**:
<!-- (v0.8.5, ADR-0014) -->
The permanent removal of a trashed **Object** once its 15 days are up — the row and its Tags, relationships, embeddings and attachment files all go, and a **Tombstone** is written. Runs as an opportunistic background pass whenever the laptop is awake, or immediately via "Delete now". Irreversible, and the only irreversible operation in the Vault.
_Avoid_: Hard delete, permanent delete (fine in code; "purge" is the term here)

**Tombstone**:
<!-- (v0.8.5, ADR-0014) -->
The minimal record that a **Purge** happened — an Object id and a purge time, and deliberately nothing else. It exists so the other device can apply the same deletion: a pull that asks "what changed since X" has no way to express "this no longer exists", so without a Tombstone a purged Object would silently reappear on any device that was offline when it happened. Not a copy of the Object and not a recovery mechanism.
_Avoid_: Gravestone, deletion record (it records that a purge occurred, not what was purged)

**Deletion Marker**:
<!-- (v0.20.1, ADR-0027) -->
The trace a deleted capture leaves in the mobile **Capture Stream** — the Object Type's icon and the words "Deleted on desktop", sitting where the bubble was, plus "In Trash — restore on desktop" while it is still restorable. Its whole job is to distinguish *this was deleted* from *this never arrived*; it carries no title, no content and no action, because retrieval is a desktop operation. Every other mobile surface (Timeline, Notes, Search, Browse) continues to omit deleted Objects entirely — the Marker belongs to the scrollback, not to the surfaces you use to find things.
_Avoid_: Deleted bubble, ghost, placeholder (a Marker is not a degraded rendering of the Object — it deliberately holds nothing of it)

**Timeline**:
A top-level browsing view, peer to Folder view, Tag view, and Canvas view, grouping Objects into date buckets (Today, Yesterday, This Week, then by year). Supports the same Tag/Collection/Object-Type filters as the rest of the Vault, so it can be narrowed (e.g. "F1 notes since 2024"). A time-bounded Search query is a shortcut into this same filtered Timeline, not a separate mechanism.

**Search Results Canvas**:
An ephemeral Canvas populated by a Search query — the real Objects matching the query (top 50, ranked), rendered on a distinct, dashed-bordered surface, fully interactive: open any Object, remove individual results from view (curation — affects only this ephemeral view, never the Object itself), or switch to a plain ranked List to reach matches beyond the top 50 and hand-pick additional ones in. Always disappears when the user navigates away or runs a new search — it has no saved form of its own (see **File as Collection**). Never part of the Sync-managed Canvas or Collection system while in this state.
_Avoid_: Saved Search (there is no persisted form of the results canvas itself — see File as Collection and Search History for what "saving" actually means here)

**File as Collection** (search action):
The save action on a Search Results Canvas: creates a real, `user`-created **Collection** (with a Canvas box) and **Files** every currently-included result into it — the same claim a Canvas-box drag makes (ADR-0024; until v0.19.4 both were Pinning) — not a new mechanism, not a special Collection variant. Once filed, it behaves exactly like any other Collection: visible on the Inbox board immediately, and open to gaining *new* members through later **Sync** passes (an unrelated future Object can still match its centroid), while Sync never re-files the members the user put there.

**Search History**:
A lightweight, timestamped log of past Search query strings (not results, not layout) — lets the user revisit or re-run a query, the way a browser's search history works. Independent of whether any given search was ever filed as a Collection.

**Vault**:
The complete, isolated data space belonging to one user — all their Objects, tags, folders, and the knowledge graph between them. No cross-Vault access or collaboration exists.
_Avoid_: Workspace, team, account (account is the auth/identity concept; Vault is the data concept)

**Device** (v0.21, ADR-0032):
One phone that has been approved on the desktop and holds its own credential for reaching this **Vault**. A Device has a name, a platform, a last-seen time, and can be revoked on its own without affecting any other. Revoking leaves the Device listed — the list's job is to explain what happened to a phone that stopped syncing, so a row that vanished would explain nothing. Devices are per-Vault and never synced to the phone; the phone knows only its own.
_Avoid_: client, session, seat, login. Nothing here is a session (there is no expiry and no refresh) and nothing is a login (there are no accounts — CONTEXT's Vault is single-user by construction).
_Note (v0.30.3):_ **Disconnect** is the UI verb for revoking, on both apps. It is chosen by the user and means exactly *revoke*: the credential dies and the phone must scan a new **Pairing Code**. It is **not** the inverse of **connected** below, which is only about a channel being held open right now. A Device can revoke itself from the phone (`DELETE /devices/me`). And the desktop's list is capped at the device limit: live Devices always show, revoked ones fill the remaining room newest first, and older revoked rows fade out. That narrows "revoking leaves the Device listed" to "while there is room for it", the user's rule (2026-09-24).
_Note (v0.27, ADR-0042):_ a Device also carries a **Sync Report** and a **connected** state, and the two mean different things. The Sync Report is what the phone last *said about itself* — when it last ran, whether that run was clean, and how many Objects and attachments it still has to send — and only the phone can know any of it. **Connected** means the phone is holding a channel open to the desktop right now, which is also the only condition under which the desktop can ask it to sync. Neither is **last-seen**: that records only that the phone spoke, is written at most once a minute, and cannot tell a pull from a health probe. A Device that has never reported is *unknown*, which is deliberately not the same as *failing*.

**Pairing Code** (v0.21, ADR-0032):
The short-lived value inside the desktop's pairing QR. Sixteen random bytes, held in memory only, valid for two minutes, usable exactly once, and dead after five wrong attempts. **A Pairing Code grants nothing on its own** — claiming one raises an approval prompt on the desktop, and only an explicit Approve mints the credential a **Device** then holds. This distinction is the whole of v0.21: before it, the QR carried the credential itself, so seeing the screen *was* pairing.
_Avoid_: **token** (the token is the long-lived credential a Device holds — these are never the same value, and calling the code a token is precisely the confusion the design removes), PIN, OTP, one-time password (it is never typed by a human, so nothing about it is shaped for entry), invite code, pairing key.

## Relationships

- A **Vault** belongs to exactly one user, and a user has exactly one **Vault**
- A **Vault** contains many **Objects**, including one or more **Canvases**
- The **Inbox** is the default **Canvas** every new capture lands on, and the only one **Sync** ever touches
- A **Custom Canvas** is both an **Object** (a card on its host Canvas) and a **Canvas** (the surface its own children sit on) — the only concept that is both. **Canvases** nest (Inbox → Custom Canvas → Custom Canvas, no deeper); **Objects** never contain Objects
- A **Note** is itself an **Object**, but content embedded within a **Note**'s body is not independently an **Object**
- An **Object** may belong to many **Collections** (via shared **Tags**), but has exactly one **Primary Collection** for Canvas placement
- An Object on a **Custom Canvas** may still have a **Primary Collection** — it appears in that **Folder** like any other member, it just isn't rendered inside that Collection's box on the **Inbox** (boxes are an Inbox concept). Deliberate asymmetry: refusing the assignment instead would make Folders lie about what they contain
- A **Folder** (filing-system view) and a bordered Canvas box are both renderings of a **Collection**, not separate concepts
- **Folders do not nest.** A "subfolder" is a **Tag**-filtered view of a **Collection**, never a second hierarchy — there is no parent Collection and no child Collection (v0.8 D1; v0.20's tree guide lines are a legibility device over a flat tree, not a claim of nesting). **Canvases** nest, Collections do not
- **Quick Open** is a user-ordered shelf of **Collections** and makes no claim on any **Object** — unlike **Pinning**, **Filing** and **Tag opt-out**, **Sync** neither reads nor respects it
- **Locking** a box is the second Collection-scoped claim that **Sync** neither reads nor respects (ADR-0038). It answers to the layout engine: a locked box is never arranged unprompted, and everything the user does by hand — adding, dragging, moving, tidying on request — still works
- A **Pinned** **Object** is excluded from **Sync** entirely; a **Filed** Object only has its **Primary Collection** protected, and a **Tag opt-out** protects one Tag on one Object (ADR-0024)
- **Filing** an Object gives it a **Collection Tag** named after the Collection. A user's Filing writes it immediately; **Sync**'s own filing may only propose it as an **Insight**, because a Collection is defined by its shared Tags and Sync writing that Tag back would let its next pass read its own guess as evidence (ADR-0031)
- A **Collection Tag** is a **Tag** and nothing more — deleting it does not unfile the Object. Unfiling removes that one Collection's stamp and no other (ADR-0035). A **Tag opt-out** outranks it permanently
- When a **Primary Collection** is decided, **Filing** outranks a **Tag** the user wrote that names a Collection, and that Tag outranks similarity. A Tag that **Sync** itself suggested decides nothing (ADR-0035)
- **Sync** mutates Objects (Primary Collection, Tags, new Collections); **Insights** only ever suggests — the user decides whether a suggestion becomes real
- A **Search** query renders a **Search Results Canvas**; **File as Collection** turns its current contents into a real **Collection** (Filed members, open to future Sync-driven growth) — the Canvas itself is never persisted, only the query (**Search History**) or the filed Collection outlive it
- The **Capture Stream** (mobile) is a bubble-rendered, origin-filtered view of the same **Objects** shown elsewhere — Search and **Timeline** remain separate, non-chat surfaces on mobile
- An Object in the **Trash** is still an Object: it keeps its Collection, Tags and relationships, and **Sync** and **Insights** both skip it. **Purge** is what actually ends it, and a **Tombstone** is all that is left
- A **Deletion Marker** is the **Capture Stream**'s rendering of an Object that is in the **Trash** or has been **Purged** — a view like every other bubble, not a stored message (ADR-0007 still holds). Deletion and restoration happen on the desktop only; the phone shows the outcome and offers no action on it

## Example dialogue

> **Dev:** "So when we say 'multi-user,' does that mean people share a Vault, like a Notion team workspace?"
> **Domain expert:** "No — every person gets their own private Vault. Nobody ever sees inside someone else's. It's a single-player tool that happens to be distributed to many single players."
> **Dev:** "And can one person have more than one Vault — say, personal vs. work?"
> **Domain expert:** "No, one Vault per person. Compartmentalization happens through tags and Collections, not separate Vaults."
> **Dev:** "If I paste a photo into a Note, is that photo its own Object?"
> **Domain expert:** "No. It's locked to that Note, like in Apple Notes — no independent tags or graph relationships. But it should still be OCR'd/captioned so the Note it lives in is searchable by its contents. If I drag that same photo onto the Canvas instead, now it's its own Object."

## Flagged ambiguities

- None currently — all resolved above.
</content>
