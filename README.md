# Tesseract

**A digital brain that files itself.**

Tesseract is a personal knowledge system that puts note-taking, an infinite canvas, a
filing system, and a knowledge graph in one place — and then does the filing for you.
You capture. It organises. Nothing leaves your machine.

It is deliberately single-player. Your Vault is yours: no shared workspaces, no teams,
no accounts, no cloud.

---

## The idea

Every notes app makes you answer a question at the worst possible moment: *where does
this go?* You're mid-thought, or walking, or in a meeting — and the app wants a folder.

Tesseract never asks. Everything you capture lands in one place, the **Inbox**. Later,
when you ask it to, **Sync** reads what's there and files it: it groups related things,
names the groups, and lays them out on a board. If it gets something wrong, you move it
— and it never touches that item again.

```mermaid
flowchart LR
    A["Capture<br/>note · photo · voice · link"] --> B["Inbox<br/>one place, no decisions"]
    B --> C{"Sync<br/>when you ask"}
    C --> D["Collections<br/>grouped, named, laid out"]
    C -.->|"you moved it"| E["Filed by you<br/>never re-filed"]
```

---

## What makes it different

**You never file anything.** There is one destination for everything you capture. The
organising happens afterwards, in a pass you trigger — not in a dialog box that
interrupts the thought.

**The AI suggests; it doesn't act.** This is a hard line in the design, not a setting.
Two separate systems: **Sync** is the only thing that can ever change how something is
filed, and it only runs when you press the button. **Insights** watches in the
background and can *only* make suggestions — "these three notes are duplicates", "these
two tags are the same tag" — which sit in a feed until you approve or dismiss them. Nothing is ever silently reorganised behind you.

**Correcting it is permanent.** Move something into a group by hand and Sync will never
re-file it. Tag something with a group's name and Sync files it there. Take it back out
and it goes back to Sync. **Pin** it and Sync leaves it alone entirely. You don't have to
fight the same wrong guess twice.

**The canvas holds real things, not pictures of things.** It looks like an infinite
whiteboard, but every card on it is a first-class Object with its own tags, links, and
place in the graph. A bookmark on the board is the same bookmark you'll find in search.
Groups render as boxes that **size and arrange themselves** around what's in them — and
pinning a card is how you claim its spot.

**The AI runs entirely on your own hardware.** Titles, summaries, tags, image
descriptions, duplicate detection, voice transcription — all of it happens on your
machine. There is no API key to add, no account to create, and nothing about your notes
is sent anywhere. Capture works with the Wi-Fi off. (Besides downloading the models
you choose and checking for app updates, the one thing that reaches the internet is
fetching a link's title and thumbnail when you save a bookmark. It visits the page you
saved, and nothing else.)

---

## What it offers

### Capture from wherever you are

Your phone is a capture device with a chat-shaped surface — the **Capture Stream**.
Type a thought, snap a photo, paste a link, or tap the mic. It all lands in the same
Inbox as everything on the desktop.

Voice memos are the sharpest version of this: **record, and the phone transcribes it
on-device**, drafts a title and tags, and pushes the finished thing across. No upload,
no waiting on a service. It keeps working with the screen off, one memo at a time, in a
queue you can open and reorder. Recording pauses and resumes, so an interruption doesn't
cost you the memo. A memo the phone can no longer transcribe (after a reinstall, say) gets
transcribed on the laptop instead.

Links get treated as links, not as notes that happen to contain a URL — send one and it
arrives as a bookmark, fetches its own title and thumbnail, and keeps whatever you typed
around it as a comment beside it.

### Write properly

A rich-text editor in the Apple Notes mold — headings, lists, tables, inline images and
drawings. A note can be stored as markdown instead of rich text — chosen when you create
it — if you'd rather its content stay in a plain, portable form. Wikilinks between notes
create real edges in the graph.

Coming from Obsidian? Point Tesseract at your vault and it imports the lot — notes,
tags, folders, wikilinks, image embeds — turning folders into Collections and
frontmatter into tags, then shows you what it proposed before anything settles.

### Four ways to look at the same thing

There is one set of data and several lenses onto it. Change something in one and the
others agree immediately.

| Lens | What it's for |
|---|---|
| **Canvas** | Spatial. See everything at once, grouped into boxes, and move things by hand |
| **Folders** | Structural. The familiar tree, generated from the same Collections the boxes show |
| **Timeline** | Temporal. Today, Yesterday, This Week, then by year — filterable by tag or type |
| **Search** | Hybrid keyword + meaning. Results open as their own throwaway board you can curate |

A search you liked can be **filed as a Collection** in one action — the results become a
real group, and stay open to gaining new members later.

### A board of your own

Beyond the Inbox, you can make a **Custom Canvas**: a named board that is itself an
Object sitting on the Inbox. Everything on it stays real and searchable, but Sync leaves
it completely alone. It's for the things you want arranged *your* way — a project, a
mood board, a plan — without an algorithm having opinions about them.

### It notices things

Left running, Insights quietly looks for duplicates and near-duplicates, spots
relationships between Objects, and flags tags that are really the same tag. Each finding
waits in a feed. You approve the good ones.

### Deleting is never scary

Delete is soft. Things go to Trash with 15 days on the clock and a one-tap restore, and
a device that was offline while something was purged won't resurrect it.

---

## Object types

Everything in a Vault is an Object, and every Object — whatever its type — carries tags,
backlinks, relationships, an AI title and summary, dates, source, and attachments.

`Note` · `Voice Memo` · `PDF` · `Image` · `Video` · `Bookmark` · `Website` ·
`Canvas Drawing` · `Task` · `Project` · `Contact` · `Idea` · `Code Snippet` ·
`Research Paper` · `Custom Canvas`

---

## Two devices, one Vault

The desktop app *is* the backend. There is no server in the middle — your phone talks to
your laptop directly over your own network, and the Vault lives on your disk where you
can back it up like any other folder.

```mermaid
flowchart LR
    P["Phone<br/>capture · transcribe · browse"] <-->|"your network only"| D["Desktop<br/>the Vault · the AI · the canvas"]
    D --- S[("Your disk")]
```

Capture on the phone works whether or not the laptop is on. Anything not yet delivered
waits, and goes across the next time the two can see each other.

Search works the same way round. The phone searches its own copy by keyword offline; ask
it for a *meaning* match and it sends the laptop a few hundred bytes — the words you
typed — and gets back a ranked list of ids, which it renders from rows it already has. No
note content crosses the link, and no model runs on the phone. With the laptop asleep it
falls back to its own keyword search and says so on screen.

Pairing a phone is a QR code and an approval prompt: the code is single-use and lives for
two minutes, the token it mints is stored only as a hash, and either side can disconnect
the phone afterwards. The laptop shows whether the phone is synced, and can ask an open
phone to sync now.

---

## Status

**Pre-1.0, and honest about it.** Tesseract is built and running, but it is a personal
project in active development rather than a finished product — expect rough edges, and
expect to be the one who finds them.

- **Desktop:** Windows, plus a best-effort Apple Silicon macOS build
- **Mobile:** Android. iOS is not planned for now
- **Single-user by design.** Collaboration is not a missing feature; it is a decision

The v1.0 bar is a simple one: *this is the tool you actually use every day, and you've
stopped opening Apple Notes, Obsidian, and Excalidraw alongside it.*

---

<!--
  SCREENSHOTS — drop files into docs/assets/ and uncomment this block.
  Worth capturing, in this order:
    inbox-canvas.png   the Inbox with several Collection boxes, laid out
    sync-before-after.png  a loose Inbox, then the same board after a Sync pass
    insights-feed.png  the Insights feed with a duplicate suggestion pending
    note-editor.png    a real note with an image and a table
    capture-stream.png the phone's Stream with a voice memo, transcript visible
    search-results.png the dashed-border ephemeral results board

| | |
|---|---|
| ![The Inbox](docs/assets/inbox-canvas.png) | ![Insights](docs/assets/insights-feed.png) |
| *Everything lands here. Sync groups it.* | *Suggestions wait for you.* |
| ![Capture Stream](docs/assets/capture-stream.png) | ![Search](docs/assets/search-results.png) |
| *Capture on the phone, transcribed on the phone.* | *Results as a board you can curate.* |
-->

## Documentation

The thinking behind the product, for anyone who wants it:

- [`CONTEXT.md`](CONTEXT.md) — the vocabulary, defined precisely. Start here
- [`WHATS_LEFT.md`](WHATS_LEFT.md) — what is unbuilt, what is half-built, and what has never been checked
- [`docs/`](docs/) — index of everything else: decisions, plans, working records, release and run guides
- [`docs/digest/`](docs/digest/) — nine short reading copies, if the canonical files are too long
<!-- - [`docs/adr/`](docs/adr/) — the architectural decisions and the tradeoffs behind them
- [`ROADMAP.md`](ROADMAP.md) — what's built, in the order it was built
- [`docs/records/KNOWN_ISSUES.md`](docs/records/KNOWN_ISSUES.md) — what's rough, per version -->
