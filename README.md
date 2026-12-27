# Tesseract

**A digital brain that files itself.**

Tesseract puts notes, an infinite canvas, folders and a knowledge graph in one app — and then
does the filing for you. You capture; it organises. Nothing leaves your machine.

It is single-user on purpose: your Vault is yours. No shared workspaces, no accounts, no
cloud.

---

## Get it for Mac

**[Download Tesseract for Mac](https://github.com/Sah-Nikhil/Tesseract/raw/mac-v1.0/download/Tesseract-mac-v1.0.dmg)**
(about 24 MB). For a Mac with an Apple chip (M1 or newer) and macOS 13.3 or newer. The app calls itself 0.20.0.

1. Open the file and drag **Tesseract** into **Applications**.
2. Open Tesseract. macOS says it can't check the app, because it isn't signed with a paid Apple account. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down, click **Open Anyway** beside Tesseract and confirm.
4. Tesseract opens with its setup, and offers to download its AI models there.

Already have Tesseract on this Mac? Quit it and copy your Vault's folder somewhere safe before you open this one. An older
version can't open the Vault afterwards.

**On an iPhone**, as a trial: there is nothing to download. You put the app on your own phone with Xcode and a cable, and with
a free Apple ID you do it again every 7 days. Steps: [`docs/ops/run.md`](docs/ops/run.md) § "iPhone (a trial, on a Mac)".

---

## The idea

Most notes apps ask *where does this go?* at the worst moment — mid-thought, walking, in a
meeting. Tesseract never asks. Everything you capture lands in one place, the **Inbox**.
When you press **Sync**, it groups related things, names the groups and lays them out on a
board. If it gets something wrong, move it, and it won't move it back.

```mermaid
flowchart LR
    A["Capture<br/>note · photo · voice · link"] --> B["Inbox<br/>one place, no decisions"]
    B --> C{"Sync<br/>when you ask"}
    C --> D["Collections<br/>grouped, named, laid out"]
    C -.->|"you moved it"| E["Filed by you<br/>never re-filed"]
```

---

## What makes it different

**You never file anything.** Everything goes to one place. Organising happens later, when you
press a button, not in a dialog that interrupts you.

**The AI suggests; it doesn't act.** Only **Sync** changes how things are filed, and only when
you press it. **Insights** runs in the background but can only *suggest* — "these three notes
are duplicates", "these two tags are the same tag" — and waits for you to approve or dismiss.

**Your corrections stick.** Move something into a group and Sync won't move it again. Tag it
with a group's name and Sync files it there. Take it out and Sync takes over again. **Pin** it
and Sync leaves it alone completely.

**The canvas holds real things.** Every card on the board is a full Object with its own tags
and links — the bookmark on the board is the same one you'll find in search. Groups show as
boxes that size and arrange themselves; pin a card to hold its spot.

**The AI runs on your own hardware.** Titles, summaries, tags, image descriptions, duplicate
detection, voice transcription — all on your machine. No API key, no account, nothing about
your notes sent anywhere. Capture works offline. (The internet is used only to download the
models you choose, check for app updates, and fetch a saved link's title and thumbnail.)

---

## What it offers

### Capture from anywhere

On your phone, the **Capture Stream** works like a chat: type a thought, snap a photo, paste a
link or tap the mic. It all lands in the same Inbox as the desktop.

**Voice memos** are transcribed on the phone, given a title, and sent across — no upload, no
waiting on a service. Transcription keeps going with the screen off, one memo at a time, in a
queue you can open and reorder. Recording can pause and resume. If the phone can no longer
transcribe a memo (after a reinstall, say), the laptop does it. On an iPhone the laptop always does it.

A link arrives as a bookmark, fetches its own title and thumbnail, and keeps anything you
typed around it as a comment.

### Write properly

A rich-text editor like Apple Notes — headings, lists, tables, images and drawings. A note
can be stored as markdown instead, if you want plain portable text. Wikilinks between notes
become real links in the graph.

Coming from Obsidian? Import your vault — notes, tags, folders, wikilinks, images. Folders
become Collections, frontmatter becomes tags, and you review the result before it settles.

### Four ways to look at the same thing

One set of data, several views. Change something in one and the others agree.

| View | For |
|---|---|
| **Canvas** | Seeing everything at once, grouped into boxes, moved by hand |
| **Folders** | The familiar tree, built from the same Collections the boxes show |
| **Timeline** | Today, Yesterday, This Week, then by month or year — filterable |
| **Search** | Keywords plus meaning. Results open as a temporary board you can trim |

Like a search? **File it as a Collection** in one step, and it can keep gaining members later.

### A board of your own

A **Custom Canvas** is a named board that sits on the Inbox as a card. Everything on it stays
real and searchable, but Sync never touches it — for things you want arranged your way.

### It notices things

In the background, Insights looks for duplicates, likely links between notes, and tags that
mean the same thing. Each finding waits in a feed for you.

### Deleting is never scary

Deleted things go to Trash for 15 days, with one-tap restore. A device that was offline while
something was permanently deleted won't bring it back.

---

## Object types

Everything in a Vault is an Object, and every Object has tags, backlinks, links, an AI title
and summary, dates, a source and attachments.

`Note` · `Voice Memo` · `PDF` · `Image` · `Video` · `Bookmark` · `Website` ·
`Canvas Drawing` · `Task` · `Project` · `Contact` · `Idea` · `Code Snippet` ·
`Research Paper` · `Custom Canvas`

---

## Two devices, one Vault

The desktop app *is* the server. Your phone talks to your laptop directly, over your own
network, and the Vault is a folder on your disk that you can back up like any other.

```mermaid
flowchart LR
    P["Phone<br/>capture · transcribe · browse"] <-->|"your network only"| D["Desktop<br/>the Vault · the AI · the canvas"]
    D --- S[("Your disk")]
```

- Capture on the phone works whether the laptop is on or not; anything waiting goes across
  next time they can see each other.
- The phone searches its own copy by keyword. For a search by *meaning*, it sends just the
  words to the laptop and gets back a ranked list — no note content crosses. If the laptop is
  asleep, it falls back to keyword search and says so.
- Pairing is a QR code plus an approval on the laptop. The code works once, for two minutes.
  Either side can disconnect the phone later. The laptop shows whether the phone is synced and
  can ask an open phone to sync now.

---

## Status

**Pre-1.0.** Tesseract is built and in daily use, but it is a personal project in active
development — expect rough edges.

- **Desktop:** Windows, and macOS on Apple chips (this branch, new: used on one Mac so far)
- **Mobile:** Android. iPhone as a trial you install yourself with Xcode; not in the App Store
- **Single-user by design** — collaboration is a decision, not a missing feature

The v1.0 bar: *this is the tool you use every day, and you've stopped opening Apple Notes,
Obsidian and Excalidraw alongside it.*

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

- [`CONTEXT.md`](CONTEXT.md) — the vocabulary. Start here
- [`WHATS_LEFT.md`](WHATS_LEFT.md) — what's unbuilt, half-built or never checked
- [`docs/`](docs/) — everything else: decisions, plans, records, release and run guides
- [`docs/digest/`](docs/digest/) — short summaries, if the full files are too long
<!-- - [`docs/adr/`](docs/adr/) — the architectural decisions and the tradeoffs behind them
- [`ROADMAP.md`](ROADMAP.md) — what's built, in the order it was built
- [`docs/records/KNOWN_ISSUES.md`](docs/records/KNOWN_ISSUES.md) — what's rough, per version -->
