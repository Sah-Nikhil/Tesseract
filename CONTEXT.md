# Tesseract

A personal knowledge system: note-taking, an infinite canvas, a filing system and a knowledge
graph in one "digital brain". Many people can use it, but each person's data is entirely
their own — there is no shared workspace.

## Language

### Objects and their content

**Vault**:
All of one person's data — their Objects, Tags, Collections and the graph between them. One
per person; nothing crosses between Vaults.
_Avoid_: Workspace, team, account (account is identity; Vault is data)

**Object**:
A first-class item in the Vault's graph, with Tags, relationships, an AI title and summary,
dates, a source and attachments. Only things placed directly on a **Canvas** (including a
**Note** itself) are Objects.
_Avoid_: Note, item, entity (when a more specific type applies)

**Object Type**:
One of a fixed set defined in code: Note, Voice Memo, PDF, Image, Video, Bookmark, Website,
Canvas Drawing, Task, Project, Contact, Idea, Code Snippet, Research Paper, Custom Canvas. Users
can't add types; a few types carry extra fields (a Task's status and due date, for example).

**Note**:
An Object that is a rich-text document, like Apple Notes. Images, drawings and tables inside
a Note's body are part of the Note, not Objects of their own.
_Avoid_: Document, page

**Thought**:
A short piece of text the user wanted to keep, with no title and no page. It can be turned into
a **Note**. Planned, not built: today a typed message on the phone becomes a Note.
_Avoid_: message, idea, quick note

**Content Format**:
How a Note's body is stored — rich text (the default) or markdown — chosen once when the Note
is created. It changes storage, not what the Note is.
_Avoid_: File type, format

**Relationship**:
A typed link between two Objects: `relatedTo` (default), `partOf`, `blocks`, `duplicateOf`,
`mentions`. Made by a wikilink in a Note or the "link to…" picker; a connector arrow on a
Canvas is planned but not built. Links the AI proposes arrive as **Insights** and need
approval.
_Avoid_: Link, connection, backlink (a backlink is the same Relationship seen from the other end)

### Where things live

**Canvas**:
An infinite surface you pan and zoom, where Objects are pinned up like cards on a bulletin
board. It is not a drawing tool — sketching happens inside a **Canvas Drawing** Object. There
are two kinds: the **Inbox** and **Custom Canvases**.

**Inbox**:
The one Canvas every new capture lands on, and the only one **Sync** organises. You are never
asked where to save something.

**Custom Canvas**:
A named Canvas that is itself an Object, sitting as a card on the Inbox or on another Custom
Canvas (one level deep at most). What's on it is real and searchable, but **Sync never touches
it**.
_Avoid_: Sub-canvas, board, page

**Tag**:
A label on an Object. An Object can carry many.
_Avoid_: Category, label (when a more specific term applies)

**Collection**:
A named group of Objects, usually defined by shared Tags — created by Sync (e.g. "Formula 1")
or by the user. It is the one idea behind what people call categories, folders and boxes.
_Avoid_: Category, folder (those are views of a Collection)

**Primary Collection**:
The one Collection an Object is drawn inside on the Canvas. An Object can belong to many
Collections but has one Primary Collection: the one the user **Filed** it into, or else one
named by a Tag the user wrote, or else the closest match Sync finds.

**Collection Tag**:
The Tag an Object gets, named after its Collection, when it is **Filed** there. It is an
ordinary Tag with nothing special about it. Taking the Object out of the Collection removes
that one Tag again; moving it to another Collection keeps both.
_Avoid_: Folder tag, auto-tag, implicit tag

**Quick Open**:
A short shelf of Collections, in an order the user chooses, shown in the Folder view. It is
about quick access only; Sync ignores it.
_Avoid_: Favourite, starred, bookmarked, pinned folder

### Claims the user makes

**Pinning**:
The user telling Sync to leave an Object completely alone — never refile it, rearrange it or
suggest Tags for it. Only the Pin control does this.
_Avoid_: filed, held (see **Filing** and **Placement**, which are weaker)

**Filing**:
The user choosing an Object's Primary Collection by hand — dragging a card into a box, moving
it in the Folder view, **File as Collection**, or approving an **Import Review**. Sync won't
refile it, and that is all: it still gets Tag suggestions and is still arranged by its box.
Taking it out of the Collection hands it back to Sync.
_Avoid_: pinning, placing

**Tag opt-out**:
The record that the user removed a particular Tag from a particular Object, so Sync never adds
it back. Adding the Tag again by hand removes the opt-out.

**Placement**:
Where an Object sits *inside* its box. Boxes arrange their own cards; pinning a card inside a
box holds it in place.
_Avoid_: placed, held, locked (as separate ideas — Pin is the one control)

**Locking** (a box):
The user saying "I arrange this box myself". A locked box is never rearranged automatically,
but still accepts new cards, moves when dragged, and tidies when asked. Sync ignores it.
_Avoid_: pinned box, frozen, locked Collection

### What the system does

**Sync**:
The process the user starts with a button. It files Objects the user hasn't filed, draws and
labels the Canvas boxes, and creates new Collections when it finds a group. The only automatic
process that changes an Object's Primary Collection or Tags. It skips a Pinned Object
completely and only the Collection of a Filed one.
_Avoid_: Organize, categorize (as the name of the process)

**Insights**:
A background process that finds duplicates, near-duplicates and likely Relationships, and
suggests them in a feed. It never changes anything itself; the user approves or dismisses
each one. The Insights screen also has a **Background work** panel saying what the app is
processing — those jobs are not Insights.
_Avoid_: Suggestions, Nudges

**Obsidian Import**:
A one-time copy of an Obsidian vault's notes, tags, folders, wikilinks and images into the
Vault. Not live and not two-way; importing twice makes duplicates.
_Avoid_: Sync, import sync (unrelated to **Sync**)

**Import Review**:
The Insight where the user confirms, per imported folder, the Collection an Obsidian Import
proposed. Approving files the Notes; it doesn't pin them.

### Deleting

**Trash**:
Where a deleted Object waits for 15 days, keeping everything, hidden from normal views.
Restoring puts it back exactly as it was. Only Objects go to Trash. The phone can put them
there too (ADR-0066); only the desktop shows the Trash and restores.
_Avoid_: Archive, recycle bin, soft delete

**Purge**:
Permanent removal of a trashed Object after 15 days, or at once via "Delete now". The only
thing in the Vault that can't be undone.
_Avoid_: Hard delete, permanent delete

**Tombstone**:
The minimal record that a Purge happened — an id and a time — so the other device deletes its
copy too instead of bringing it back.
_Avoid_: Gravestone, deletion record

**Deletion Marker**:
What a deleted capture leaves in the phone's **Capture Stream**: the type's icon and "Deleted
on desktop". It holds nothing of the Object and offers no action; it just shows the capture
was deleted, not lost.
_Avoid_: Deleted bubble, ghost, placeholder

### Finding things

**Timeline**:
A view of Objects grouped by date (Today, Yesterday, This Week, then by month or year), with
the same filters as everywhere else.

**Search Results Canvas**:
A temporary Canvas holding the top 50 results of a search. You can open or remove results, or
switch to a list; it disappears when you leave or search again.
_Avoid_: Saved Search

**File as Collection**:
The save action on a Search Results Canvas: it creates a real Collection and **Files** the
current results into it. Sync can still add new members later.

**Search History**:
A list of past search queries — not results.

### The assistant

**Alfie**:
Tesseract's assistant. It answers from the user's own Vault and saves something only when the
user asks for it or accepts its offer. Planned, not built.
_Avoid_: bot, AI (as its name)

### The phone

**Home**:
The screen the phone app opens on: what needs the user's attention now. It shows things that
live in the Vault and holds nothing of its own. Planned, not built.
_Avoid_: Daily Brief, dashboard, feed

**Capture Stream**:
The phone's chat-style view of what you captured there. Each bubble is a live view of a real
Object, not a message.
_Avoid_: Chat, Inbox chat, messages

**Transcription Queue**:
The phone's list of voice memos waiting to be transcribed and titled on the phone, one at a
time, even with the screen off. Its order is capture order until someone drags a row. A
failed memo waits for a manual retry. The desktop can also transcribe a memo the phone can't
(ADR-0043), in its own queue — the two never swap entries.
_Avoid_: Job queue (the desktop's), pipeline, background task

**Device**:
A phone approved on the desktop, with its own credential for this Vault. Each can be
disconnected on its own. **Disconnect** is the word used in both apps and means revoke: the
credential dies and reconnecting needs a new Pairing Code. Disconnected phones are not
listed (the user's rule, 2026-11-22; before that they stayed listed while there was room
under the device limit).
_Avoid_: client, session, seat, login

**Pairing Code**:
The short-lived value in the desktop's pairing QR code: valid two minutes, usable once. It
grants nothing by itself — only approving on the desktop creates a Device's credential.
_Avoid_: token (the long-lived credential — never the same value), PIN, OTP, one-time
password, invite code, pairing key

**Sync Report**:
What a Device last said about itself: when it last synced, whether that worked, and how much
it still has to send. Only the phone knows this.

**Connected**:
A Device is Connected while it holds a channel open to the desktop — the only time the
desktop can ask it to sync. Not the same as "last seen", which only means the phone made some
request. A Device that has never reported is *unknown*, not *failing*.

## Relationships

- A Vault belongs to one user, and a user has one Vault.
- The Inbox is the only Canvas Sync touches. Canvases nest (Inbox → Custom Canvas → Custom
  Canvas, no deeper); Objects never contain Objects.
- A Custom Canvas is the only thing that is both an Object and a Canvas.
- A Folder and a Canvas box are two views of the same Collection. Folders don't nest: a
  "subfolder" is a Tag-filtered view of a Collection.
- An Object on a Custom Canvas can still have a Primary Collection and appear in that Folder;
  it just isn't drawn in that Collection's Inbox box.
- A Pinned Object is skipped by Sync entirely; a Filed Object only keeps its Collection; a Tag
  opt-out protects one Tag on one Object.
- Choosing a Primary Collection: Filing beats a Tag the user wrote that names a Collection,
  which beats similarity. A Tag Sync suggested decides nothing.
- Filing gives the Object a Collection Tag. The user's Filing writes it at once; Sync's own
  filing may only suggest it as an Insight. Deleting that Tag doesn't unfile the Object.
- Quick Open and Locking are about Collections, not Objects, and Sync ignores both.
- Sync changes Objects; Insights only suggests.
- A trashed Object keeps its Collection, Tags and Relationships; Sync and Insights skip it.
  Purge ends it and leaves a Tombstone.
- A Deletion Marker appears only in the Capture Stream; other phone screens simply omit deleted
  Objects. Both devices can delete; restoring happens on the desktop.

## Example dialogue

> **Dev:** "Does multi-user mean people share a Vault, like a Notion workspace?"
> **Domain expert:** "No — everyone gets their own private Vault."
> **Dev:** "Can one person have two Vaults, say personal and work?"
> **Domain expert:** "No, one per person. Tags and Collections do the separating."
> **Dev:** "If I paste a photo into a Note, is it its own Object?"
> **Domain expert:** "No, it belongs to that Note — though it's still read for search. Drag
> the same photo onto the Canvas and it becomes its own Object."

## Flagged ambiguities

- None currently.
