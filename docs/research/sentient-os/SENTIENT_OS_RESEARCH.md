# Sentient OS: what Tesseract can learn

21 December 2026. Sentient OS for macOS, release 3.2.9; the public source is at 3.2.4.

This note is about what Tesseract can take from Sentient OS. It doesn't score the two apps against each other. Like everything in `docs/research/`, it decides nothing. An ADR decides.

**How this was researched**

- Sentient OS is a Mac-only app. It wasn't installed or run. The Windows alpha is invite-only.
- Screens and behaviour come from three places:
  - its open-source code and engineering docs ([repo inventory](repo-inventory.md));
  - its README images and GIFs;
  - its website, launch films and community posts ([web capture](web-capture.md)).
- Each claim below is marked when it matters:
  - **code**: read in the source;
  - **claim**: stated by the company and not verified.
- The screenshots shown here are in `assets/`. The website's own text is in `source-text/`.

**About the Instagram account.** @rishi16x isn't a Sentient OS account. It belongs to Rishi, the founder of **Commonplace**, which [earlier research](../commonplace/COMMONPLACE_RESEARCH.md) already covers. None of its eight posts mention Sentient. Sentient OS was founded by Jesai Tarun (CEO) and Aditya Vellanki (CTO), a two-person YC Fall 2026 company. The reels are still summarised [below](#the-instagram-reels-commonplace), because four of them are newer than the Commonplace research.

---

## In one minute

- **What it is.** A free, open-source (AGPL) Mac menu-bar app. Each night it reads the sources you pick: files, screenshots, iMessage, WhatsApp, Apple Notes, Mail and Calendar. A small on-device model keeps what matters. A bigger AI of your choice then writes it into **a folder of plain Markdown notes about your life**.
- **What it does with that.** Four daytime features draw on that folder:
  - **Sidekick**: hand it a task and it does the task with its own mouse cursor.
  - **Double Tap**: tap the right ⌘ key twice and it writes a reply in your voice into the box you're typing in.
  - **Morning cards**: suggestions it prepared overnight, which run only when you approve them.
  - **Quick actions**: Summarize (⌘,) and Proofread (⌘.).
- **Where it lives.** Mostly in the MacBook's notch, a black pill at the top of the screen.
- **Traction (claim).** 857 GitHub stars. "15,000+ Mac users". About 34 releases in five months, often several a week.
- **Its strongest ideas for Tesseract:**
  - how it writes notes for an AI reader;
  - the "changed last night" signal;
  - the approve-before-acting morning cards;
  - the calm, very specific UI copy;
  - a design system that treats the user's own content differently from the app's chrome.

![How Sentient OS is built: sources feed an on-device model, which feeds a Markdown knowledge base, which feeds morning cards and Sidekick](assets/repo/readme-under-the-hood-engine.png)

*The company's own architecture card. "Runs 90% of Sentient's compute" on the Mac (claim).*

---

## Notes: how Sentient creates them and everything they offer

This is the heart of the product, and the part most relevant to Tesseract.

### Where notes live

- In `~/Sentient OS - Knowledge Base/`, an ordinary visible folder (code).
- Every note is a `.md` file. There's no database and no account. You can open the folder in Obsidian or any editor.
- In the app, the folder is called **Knowledge**. "Vault" only appears in the code.

### Where the raw material comes from

All sources start **off**. Setup asks for at least three.

| Source | How it's read | Limits (code) |
|---|---|---|
| Files | Downloads, Desktop, Documents or chosen folders | PDF, Word, Markdown, text and images. First 3 PDF pages, 8,000 characters, images shrunk to 768 px. Camera-roll photos skipped; screenshots kept. |
| WhatsApp, iMessage | Read straight from the Mac's message databases, per chat you opt into | Last 90 days, in 12 KB "conversation windows". Names come from Contacts without a prompt. |
| Apple Notes | Decoded from the Notes database | Newest 1,000. Locked and deleted notes skipped. |
| Apple Mail | Mail's local index and bodies | No attachments. Junk, drafts and bulk mail skipped. 600 per run. |
| Apple Calendar | Through macOS's calendar API | Last 7 days to next 30. Attendees left out. |
| Gmail, Google Calendar, Drive, Slack, Notion, Granola, Outlook | Through the user's own ChatGPT or Claude account connectors | Gmail's first read covers a month. Calendar's covers a year. |

There's **no manual capture** into Knowledge. There's no quick note, voice memo, share sheet or web clipper. You can only hand-write a note in its editor.

### Stage 1: the on-device "bouncer"

Each item goes, one at a time, to Gemma 4 E4B (about 3.7 GB) running on the Mac. The model returns a small verdict:

```json
{"summary":"<~30 words: what this file is>","title":"<short 3-6 word title>","junk":false}
```

- It's **fail-closed**. An unreadable answer counts as junk. Anything flagged `sensitive` is dropped.
- A regex backstop catches what the model misses: US social security numbers, valid card numbers, and "passport" followed by a code.
- Each source type gets its own prompt. Group chats get a stricter one: "Attribution is the whole game". The Mail prompt warns that "An incoming request is NOT a promise by the user" and "Old mail newly downloaded is NOT new urgency."
- Survivors are kept only until the night's run finishes, then wiped.

### Stage 2: the "Knowledge Base Architect"

The user's chosen AI then writes the notes itself. It works on a copy of the folder, and the copy replaces the real folder only if the whole run succeeds (code).

Each line it receives carries a **source tag** that tells it how far to trust the line. Examples:

- `Obsidian — USER'S OWN NOTE`
- `Apple Mail correspondence · locally read; sender claims are not user commitments`
- `Apple Calendar: local, privacy-filtered schedule snapshot; verify before acting`

Rules from the first-build prompt (quoted from the code):

- **Who reads it.** "The primary reader of this vault is another AI assistant." That AI decides what to open "from folder and file names alone".
- **Names.** "Names must be self-describing and specific. `Acme Corp/Fundraising — Term Sheets.md`, never `Notes/misc.md`. The tree IS the index."
- **The portrait.** "Write a root `README.md` FIRST — a tight, synthesized portrait of who this person is… then a map of the vault. Make a stranger AI understand this human in 60 seconds."
- **Truth.** "A confident false claim is worse than an omission." Also: "Less knowledge is WAYYY better than wrong knowledge."
- **Merge, don't list.** "One note = one real concept / theme / person / project / event, aggregating every related item. Do NOT emit one note per summary."
- **Size.** "Roughly 80–120 notes." "A few (~3) substantial notes are way better than ten tiny ones."
- **Shape:**
  - at most about 10 top-level folders, one per life domain, holding subfolders only;
  - 2 to 5 substantial notes per subfolder;
  - no empty folders.
- **Voice.** State facts as knowledge. Write "The user is fundraising for their startup in SF," not "A screenshot shows…". Never use em dashes.

### What a note looks like

- **No frontmatter.** No YAML header and no tags.
- The note opens with `# Title`, then a free Markdown body with H2 headings and bullets.
- Notes link with `[[Exact Title]]` wikilinks. A link may only point at a note that really exists.
- The path does the classifying: `Domain/Subfolder/Specific — Topic.md`.
- There are **no fixed note types** (no person or project templates). The AI invents the domain folders for each user. In the founder's sample these were Career and Professional, Education, Ideas and Interests, Life Administration, People and Relationships, Personal Systems, Places and Travel, and Sentient OS.
- The prose is long-form and third person. The website sample: "They care about visual hierarchy, interaction speed, and whether an interface makes its behavior understandable."
- Uncertainty is stated, not hidden. The founder's README note says: "Dates and figures sometimes conflict across messages; notes call out uncertainty rather than silently resolving it."

![Knowledge window, Reader View: domain folders on the left, the README portrait on the right](assets/repo/readme-constellation-view-frame-4.png)

*The founder's own Knowledge window: 88 notes, domain folders, and the README portrait as "Overview".*

### How notes change every night

A separate update prompt merges each night's new material. Its rules:

- "You are the second sieve — not every item deserves the vault." A night with nothing worth adding is fine.
- "For roughly 90% of worthwhile items the right move is editing the info into a relevant EXISTING note." A new note is right "in maybe ~5% of cases".
- "Never delete notes wholesale, never reorganize folders, never rename existing notes (links point at them)."
- "Synthesize, don't append-dump. Work an item into the narrative of its note."
- The README portrait changes only if the user's life really changed.
- The goal: "after six months of nightly merges this vault must still be tight and navigable".

### Safety nets around the AI's writes (code)

- **Your edits win.** Before a run, it fingerprints every note's path, size and modified time. If you edit a note during the run, the whole result is thrown away and retried the next night.
- **No run while you're editing.** The nightly update waits while the editor has unsaved changes.
- **A shrink guard.** A result that removes more than 80% of a large knowledge base is rejected. The user sees: "The new knowledge base removed too much existing knowledge. Your original knowledge base was kept."
- **Size limits** on files, folders and depth. A result with no README is rejected.
- **Resume after limits.** If the AI hits its usage limit, the run saves where it stopped and continues later: "try again later and the run resumes where it left off."

### When it runs

- At **3 AM** by default. A helper wakes a plugged-in Mac, even with the lid closed, then lets it sleep again (code).
- Also every 4 hours while plugged in, after 4½ minutes idle. It stops when you come back.
- Battery floors: 50% for the first run, 30% for updates.
- "Analyze Now" runs the same cycle on demand.
- The first run "may take over an hour". The app says so up front, and Sidekick works while it runs.

### The Processing window

While it reads, a window shows each item as it goes:

- "Loading on-device model", then "Analyzing your sources" with kept and junk counts.
- A **"JUST PROCESSED"** card with a thumbnail and a verdict pill. Sensitive items show "Held back: sensitive." Junk shows "Nothing worth keeping here."
- Then "BUILDING YOUR KNOWLEDGE", with a fading "THINKING" trail of what the AI is doing.
- Errors are specific and written in the first person: "The work stopped making progress, so I ended it. Everything so far is saved; hit Retry and I'll pick up right where we stopped."

![The launch film's processing scene: "Analyzing Notes" with a progress bar inside the Mac](assets/repo/readme-overnight-on-device-scene.png)

### The Knowledge window: two faces over one folder

Press ⌘⇧G to switch faces. Esc leaves the graph.

**Constellation View** (the default):

- Every note is a star, sized by how many links it has. Every wikilink is a thread between stars.
- Top-level folders become coloured, labelled constellations. The README is the sun in the middle.
- Hover a star and it lights up while the others dim. A hover card shows the domain in small caps, the note title in serif, and two preview lines.
- Click opens the note. **Back walks your link trail.** One more Back returns to the sky, with the last star glowing for about 2.6 seconds.
- **Notes changed in the last 36 hours shimmer** in cyan, tagged "Changed last night". A guard stops a full rebuild from lighting up the whole sky.
- The header reads "Your life, from above." with counts: "88 notes · 189 threads · 8 constellations".
- Empty state: "Your sky is still forming." / "Once Sentient has read your life, every note becomes a star."
- The motion rule: "stars glide, never boing". Physics with heavy damping, and Reduce Motion is respected.

![Constellation View with the sun in the middle and stars grouped into domains](assets/repo/readme-constellation-view-frame-1.png)

![Hovering a star: linked notes light up and a hover card shows domain, title and preview](assets/repo/readme-constellation-view-frame-2.png)

*Full motion: [readme-constellation-view.gif](assets/repo/readme-constellation-view.gif).*

**Reader and editor:**

- A sidebar with a pinned "Overview" (the README), a search field, folders, and **+** buttons to make a note or folder.
- The reader renders Markdown with wikilinks in sky blue. A link to a note that doesn't exist is dimmed and can't be clicked.
- **Edit** opens the raw Markdown in a plain text editor. Leaving with unsaved changes asks "Save your changes to this note, or discard them?"
- A status line at the top of the sidebar: "Saved locally on this Mac", or "Synced to Cloud MCP" with an "Encrypted" tag. It sits beside a calm white dot that is "never colored".
- Empty state: "Your knowledge will appear here after analysis. You can use Sidekick while it is being built."
- Note names are in serif. Everything else uses the system font.

Some limits worth knowing before copying any of this:

- Search matches **note names only**, not their contents.
- Deleting a note moves it to the macOS Trash **with no confirmation**.
- There's no note history.
- There's no way to say "this fact is wrong, never learn it again". The only options are editing the file or turning the source off.

### `writingstyle.md`: the voice file

- A **one-time snapshot** of your own sent messages from chats you pick. Group chats and incoming messages are left out.
- Each sample sits under a `To NAME (medium)` line.
- It's hidden from Knowledge, search and the graph. You open it from Settings → Magic Reply → "Show writing examples in Finder". Your edits are never overwritten.
- Double Tap sends it with every request, so drafts sound like you.

### Sharing your notes with other AIs (MCP)

- **Locally**, any tool can read the Markdown folder.
- **Cloud MCP** is opt-in and off by default:
  - The Mac encrypts the whole folder (AES-256-GCM) and uploads it.
  - You get a private link to paste into ChatGPT or Claude as a connector.
  - The server offers **two tools only**: `get_structure` (the folder tree plus the README) and `get_files`.
  - The app gives you a ready-made system prompt to paste in, with a Copy button.
  - Setup shows short looping videos for each AI (ChatGPT in three steps, Claude in two).
  - Turning sharing off deletes the cloud copy. If your Mac stops syncing, the copy deletes itself after 30 days.
- Marketing says "We could not read it if we wanted to." The engineering doc says the server decrypts in memory to answer requests. Treat the marketing line as overstated.

![Cloud MCP consent card: "Give your AIs your knowledge base."](assets/repo/readme-mcp-sharing.png)

### Reset

Settings → System → "Reset Sentient…" asks "Erase everything Sentient has learned?". It deletes the knowledge folder and the cloud copy, and starts onboarding again. It keeps your source choices and model choice.

---

## Every screen

The app is a menu-bar app with **one main window**. Settings and Knowledge are pages inside that window, not separate windows. The window is dark only.

| Screen | What you see and do |
|---|---|
| **Home** | Greeting by time of day ("Good afternoon, Jesai."). Top links: Agents, Analysis, Knowledge, settings. Morning cards, or the Sidekick chat. A glass composer: "What can I take off your hands?" |
| **Setup panel on Home** | A right sidebar until setup is done: "Your personal context starts here." Four reward rows (Double Tap, Proactive Intelligence, Knowledge base, Sidekick) each open a labelled example built from made-up data. |
| **Starter chips** | Chips over the composer **fill the draft but never send it**: "Find subscriptions to cancel", "Catch missed follow-ups", "Prep my next meeting". They rotate over time. |
| **Morning cards** | Each card has a small mono-caps label (`OVERDUE · 3 DAYS · GMAIL`), a serif title, a preview, one action button and "read the draft". Hover shows an X; you can also flick a card away. |
| **Letter view** | An open card. To: and Subject: fields you can edit, an editable body or numbered plan, and "Editable → Saving… → Saved". Research notes sit on dog-eared paper. |
| **Sidekick chat** | One continuous conversation. "Worked for…" expands to show each step with app icons and timings. Time dividers after 30 minutes. ⌘F searches it. |
| **Analysis popover** | Things understood so far, Last run / Next run, "Analyze Now", "Overnight on battery", source chips. |
| **Processing window** | See [above](#the-processing-window). |
| **Knowledge** | See [above](#the-knowledge-window-two-faces-over-one-folder). |
| **Agents popover** | Lists running Codex and Claude Code agents with a switch: "Let Sentient manage…". |
| **Connect your AIs** | A consent screen, then ChatGPT / Claude / Other AIs tabs with tutorial videos, a masked link and Copy buttons. |
| **Summary reader** | A floating panel that streams a summary: "TL;DR:", then details, Copy, and a chip saying what was read ("Read offscreen text too"). |
| **Permission guide** | A floating card that follows System Settings. You drag the app's icon into the permissions list. |
| **Update gate** | Updates install silently. A full-screen gate appears only if a silent install fails. |
| **Uninstall sheet** | "Before you go." / "Something here didn't land for you, and we would love to hear what. We read every note." |
| **Menu bar** | Open, status line, "Finish personal setup…", "Check for Updates…", Quit. |

![Home with five morning cards and the gift envelope "For You"](assets/repo/readme-morning-home.jpg)

*An older Home layout from the README. "I'VE READ 851 THINGS SO FAR" sits under the greeting.*

### Onboarding

1. A short film, then hands-on lessons: "One more thing. Meet Sidekick." It teaches the notch tap ("Tap your notch with your finger" / "Just to the left of your camera."), with a keyboard fallback. Take Over and Magic Reply are tried on a **made-up email**. Tapping the wrong ⌘ key sweeps a colour gradient across the word "right".
2. Pick your AI: ChatGPT, Claude, a custom endpoint, or Sentient's hosted usage ("Up to 60 active Sidekick minutes a day.").
3. An email popup: "Your email is only saved for the founders to reach out for feedback."
4. Home opens. **Personal setup is optional and deferred.** Sidekick works at once.

Model download copy: "Downloading your AI" / "Sentient's on-device model is what reads your life privately, right on this Mac. One-time download; your analysis starts the moment it lands."

---

## Daytime features

### Sidekick: "finish this for me"

- Open it by clicking the notch or tapping the right ⌘ key. **Hold** the key to speak; release to send.
- It takes screenshots of every display, reads your Knowledge, and works with **its own cursor**, so you can keep using yours.
- While it works, the notch shows the app it's in, the step it's on, and **Stop**. When it finishes, "All set" shows for about a second and the pill folds back into the notch.
- Waiting phrases rotate through 30 lines, such as "Gathering the threads…" and "Warming up the gears…".
- It runs one task at a time. It doesn't ask before each click.
- It keeps a memory file the user can edit in Settings: "Sidekick learns your preferences as you work. Edit its instructions anytime."

![Sidekick in the notch with the gradient rim, over a Gmail thread](assets/repo/readme-sidekick-notch-task-frame-2.png)

### Double Tap (Magic Reply)

- Put the cursor in a reply box and tap the right ⌘ key twice. A ⌘ "command" keycap pops up, a shimmer sits in the box, and a draft appears.
- **The draft is never sent.** You read it, change it and send it yourself.
- It uses the screen, your Knowledge and `writingstyle.md`.
- Its failure messages are specific: "Couldn't find a reply box. Use Magic Reply to respond to a message or email."

![Double Tap: the ⌘ keycap appears over an iMessage thread](assets/repo/readme-magic-reply-double-tap-frame-5.png)

![Double Tap draft written into a Gmail reply](assets/site/video-doubletap-email-db1-f3-t3.15s.png)

### Morning cards (proactive intelligence)

- **Part 1, the judge.** It reads the last 7 days of summaries and your calendar, and ranks up to 8 things worth doing.
- **Part 2, prepare.** It researches them read-only and stages **at most 5** cards: "scarcity is taste". Each card holds the finished draft, the recipient, a button label the AI wrote, and a note on what to check.
- **Part 3, act.** Nothing runs until you click. The click hands the reviewed draft to Sidekick.
- Card examples (claim): "You ghosted Carl." "You signed up for Canva Pro to make one birthday invite." "Your Denver trip expenses are due Friday. The receipts are everywhere."
- "read the plan" opens a sheet that explains in plain words what it will do, with one button: "Shall I cancel it?"
- A one-time **gift letter**: a sealed envelope card, "A GIFT FROM YOUR SENTIENT / For You", holding a letter about patterns across your life, signed "-- Your Sentient".
- Settings has a box for "What should Sentient focus on or skip?".

![A morning card's plan sheet: "Before the trial renews", explained in two short paragraphs, with one button](assets/site/site-67-teams-proactive-read-plan.png)

### Quick actions

- **Summarize (⌘,)**: reads the active window, including text scrolled out of view. YouTube uses the video's transcript. Each summary opens its **own floating panel**, so you can compare two side by side.
- **Proofread (⌘.)**: fixes the selected text **in place**. It checks that the selection hasn't changed before pasting back.

### Agent Watch (new in 3.2.5)

It watches your running Codex and Claude Code sessions. It answers their questions, approves or declines their permission requests, and makes them run a test before accepting "finished". It's not in the README yet (code).

---

## Gestures and shortcuts

| Input | What happens |
|---|---|
| Tap right ⌘ | Opens the type field |
| Hold right ⌘ (250 ms) | Dictation; release sends |
| Double tap right ⌘ (within 0.35 s) | Double Tap reply |
| Click the notch | Type field, with a small trackpad tick on hover |
| **Tap the notch with a finger** | Opens quick access. It detects the tap with the light sensor, accelerometer, gyroscope and lid angle. A calibration screen asks for five taps. |
| ⌘, / ⌘. | Summarize / Proofread |
| ⌘⇧G | Constellation ↔ Reader |
| Esc | Closes the notch, the graph or a reader |

On Macs without a notch, a slim frosted handle sits at the top of the screen.

---

## Settings: nine panes

| Pane | What's in it |
|---|---|
| Notch & Shortcuts | Shortcut key (right ⌘, right ⌥ or other); physical tap on/off; second-tap action; tap sensitivity Gentle / Standard / Firm; Calibrate…; compact notch |
| AI Models & Accounts | Main AI and Magic Reply AI chosen separately: ChatGPT, Claude, OpenRouter, LM Studio, custom, or hosted. "Test & Select" checks that a custom model can read an image. |
| Knowledge Sources | Grouped: Email & Calendar, Messages, Apps & notes, Folders. Each explains why it needs Full Disk Access and has "Stop reading". |
| Sidekick | Editable instructions and memory; a Speed ↔ Intelligence slider (Faster / Medium / Smarter) |
| Magic Reply | Reply instructions ("Saved automatically for every reply."), writing examples, provider |
| Overnight & Suggestions | Automatic analysis, overnight time, "What should Sentient focus on or skip?", notifications |
| Knowledge Sharing | Connect your AIs; "Your knowledge lives locally on this Mac." + Open folder |
| System | Updates, crash reports, analytics, "Reset Sentient…", "Uninstall…" |
| Permissions & Help | Launch at login; permissions with missing ones first; "Test & repair computer use"; "Export support file" |

The sidebar footer has "Invite friends", the version, and a gold-heart "Open source on GitHub" link.

---

## Design cues

### In the app

The design rule, quoted from their docs: "OLED black as a material; the app speaks SF, **the user's life speaks upright serif** (card titles, note names, the letter), **the machine whispers mono caps**; the AI gradient glow is jewelry (one or two glowing objects per screen); motion is physics; no em dashes."

- **Three voices in type.**
  - System sans for chrome.
  - **Instrument Serif** for anything that is *yours*: note names, card titles, letters.
  - Small monospaced caps with wide spacing for machine labels: `OVERDUE · 3 DAYS · GMAIL`, `88 NOTES · 189 THREADS`.
- **Colour.** Pure black background. Panels at about 5% white, borders at 9% white, secondary text at 55% white. One soft violet accent. Knowledge has its own periwinkle (`#8ea6ff`) and sky-blue links (`#6fb6ff`).
- **The AI gradient** runs warm yellow → orange → red → pink → violet → indigo → blue. It's used only on AI surfaces (the notch rim, progress, the logo), so a glow always means "the AI is here".
- **Status colours are rare.** The sync dot is white and "never colored". Red, amber and green are kept for a single banner slot on Home, most severe first.
- **Motion.** One spring for every phase change. "Stars glide, never boing." Things retract, never fade. Reduce Motion and Low Power are always honoured.
- **Copy.** Short, friendly and specific. The app sometimes speaks in the first person ("I'll pick up right where we stopped."). No em dashes, by rule.

![Morning cards up close: mono-caps labels, serif titles, one action button each](assets/repo/readme-proactive-morning-cards.jpg)

### On the website

- **Fonts:**
  - Satoshi for body text;
  - Cabinet Grotesk for headlines;
  - IBM Plex Mono for small labels;
  - Digital Numbers for the "03:00 AM" clock.
- **Headlines** are two short lines ending in a full stop: "Hand off the work / you're already doing." Labels use "·" separators: "01 · SIDEKICK".
- **A scroll-driven story.** The 3 AM clock rolls into place. App icons fall into a 3D funnel that becomes the orb: "It did the catching up while you slept."
- **The product as a toy.** The homepage has a working mini Knowledge window: click a file and it opens. The Teams page has clickable morning cards: "Should I send it?" turns into "Follow-up sent".
- **Demo videos** with a thin progress bar tied to playback. Numbered lists switch which demo plays.
- **Social proof**: a rolling-digit counter ("15,000+ Mac users. And counting."), Reddit quote cards and a logo strip in endless loops.
- **Reassurance sits beside each claim.** Every feature line is paired with "it waits for your approval" or "plain files you can open".

![The 3 AM section: a green digital clock and app icons falling into a funnel](assets/site/site-09-home-overnight-0300am-clock.png)

![The homepage's working Knowledge window: file tree, README, and a "Connected notes" rail](assets/site/site-17-home-knowledge-window-readme.png)

![Privacy page: a left-to-right data-flow diagram from Mac sources to "your choice" of AI](assets/site/site-40-privacy-core-hero-dataflow.png)

---

## What users complain about

GitHub issues are the only user feedback that could be read. Reddit blocked every signed-out read, and the homepage quotes are hand-picked.

- **Stealing a system shortcut.** "Please consider reverting the Command , keyboard shortcut" (#391, the most-reacted issue). ⌘, opens Settings in every Mac app.
- **Permissions that look broken.** Accessibility shows "Not checked" while it's actually granted (#378, #261, #286).
- **Sources failing quietly.** "Knowledge sources are a complete mess" (#385). "Some of the sources keep failing" (#361). One bad calendar event blocks the whole window.
- **Duplicates in lists.** Desktop, Downloads and Documents appear twice (#271).
- **Requested features:**
  - an activity log of what the agent did;
  - a way to dismiss a suggestion without running it (#302);
  - drag-and-drop files;
  - more chat sources (Telegram, Discord);
  - other languages.
- **Trust.** The top Hacker News comment: "I wouldn't trust a completely free service at analysing all my data because then I'm the product."

---

## The Instagram reels (Commonplace)

These reels are by Commonplace's founder, not Sentient's. Four are new since the [Commonplace research](../commonplace/COMMONPLACE_RESEARCH.md): 7, 11, 12 and 21 December. No transcripts were possible, so the notes below come from captions and frames.

- **Pitch, unchanged:** "the most frictionless way to organize your life… with no more effort than what you spend texting yourself."
- **New in the December films (claims, not tested):**
  - a nutrition card ("1,260 kcal" with Protein and Carbs bars);
  - a running list of who paid what (Maya $30, Ethan $60);
  - a lock-screen reminder written from context: "Leo turns 10 tomorrow";
  - a reply that bundles a reminder with a reason: "remind you about the dry cleaners at 3:15, before Maya's class."
- **App shape:** Chat / Home / Library tabs, with one composer on every tab.
- **Visual style:** a pale sky background, serif headlines with one italic word ("Organization, without the *effort*."), and notes floating as chips.

![Commonplace's December film: Chat / Home / Library tabs, and a reminder written with its reason](assets/instagram/ig-04-2026-12-11-collab-self-organizing-home-t027.8s.png)

All eight reels, with captions and frames: [web capture § B](web-capture.md#b-instagram-httpswwwinstagramcomrishi16x-and-the-real-founders).

---

## What Tesseract can learn and gain

Each idea names what Sentient does, how it could fit Tesseract (in `CONTEXT.md` words), and what it would touch. Nothing here is decided. Several would need an ADR, and those are flagged.

### Notes and knowledge

1. **A Vault portrait.** Sentient's root `README.md` is a few paragraphs on who you are, plus a map of the Vault, and the AI keeps it current.
   - **For Tesseract:** an AI-written overview Note per Vault, refreshed by Sync. It would show you the Vault "from above" and give every AI job one short piece of context.
   - **Touches:** Sync, a new AI job.
2. **An overview Note per Collection.** Sentient merges related items into a few long notes instead of one note per item.
   - **For Tesseract:** each Collection could get an AI-maintained summary of its members, such as "What's in Formula 1". It would sit beside the Objects and never replace them.
   - **Touches:** Sync, the Collection card, a new AI job.
3. **Prompt rules worth borrowing straight away:**
   - "A confident false claim is worse than an omission."
   - State facts, not sources: "The user is…", not "A screenshot shows…".
   - Prefer what already exists: about 90% of the time, update an existing home; create a new one about 5% of the time. This fits Sync creating Collections.
   - Say when facts conflict instead of quietly picking one.
   - Trust tags per source, such as "user-authored" against "sender claims are not commitments".

   These overlap with `v0.31.5` (summaries say only what was written) and `v0.31.27` (sub-tags). They can feed those plans directly.
4. **Names that work as an index.** "Names must be self-describing and specific… The tree IS the index."
   - **For Tesseract:** a naming rule for Collections that Sync creates. Prefer "Formula 1: 2026 season" over "Sports".
5. **"Changed last night."** Sentient makes stars changed in the last 36 hours shimmer, and guards against a full rebuild lighting up everything.
   - **For Tesseract:** after a Sync, briefly mark the Objects it refiled or retagged on the Inbox Canvas and in the Folder view. Hovering one would show "Moved by Sync". The [Commonplace 2.0.2 research](../commonplace/COMMONPLACE_2_0_2_RESEARCH.md) found the same need from another direction: show what the AI changed.
   - **Touches:** the Board and Folders screens; Sync records what it changed.
6. **A Constellation view of the graph.** Since this research was written, v0.42 (`docs/plans/v0.42-vault-graph.md`) has built a desktop Graph screen. The points below are refinements for it, not a new screen.
   - **Ideas worth copying:**
     - stars sized by number of links;
     - Collections as labelled, tinted clusters;
     - a hover card with the Collection in small caps, the title, and two preview lines;
     - **Back walks your link trail, then returns to the sky with the last star glowing**;
     - an empty state with a friendly line;
     - "glide, never boing" motion.
   - **Touches:** v0.42's Graph screen. The "changed since last Sync" glow (idea 5) needs Sync to record what it changed.
7. **Your edits beat the AI's.** Sentient fingerprints notes before an AI run and throws the result away if you edited anything meanwhile.
   - **For Tesseract:** check that every AI job writing to an Object (title, summary, Tags) skips Objects the user changed after the job read them. It's worth an audit against `v0.36`'s edit handling.
8. **A shrink guard on Sync.** Sentient rejects a result that would remove more than 80% of a large knowledge base.
   - **For Tesseract:** refuse, or ask before applying, a Sync result that would unfile or move most of the Vault. Tell the user in one plain sentence.
9. **A plain-Markdown mirror and an MCP endpoint.** Sentient's notes are readable by any AI through a two-tool MCP server, with a copyable system prompt and short how-to videos per AI.
   - **For Tesseract:** the desktop is already an HTTP server. A read-only MCP endpoint (`get_structure`, `get_files`) would let Claude or ChatGPT read the Vault. It could run over Tailscale, with no cloud copy.
   - **Needs an ADR.** It changes the API in `IMPLEMENTATION_PLAN.md`, and it needs the same `revoked_at IS NULL` care as phone tokens.
10. **A visible instructions file.** Sentient keeps user-editable files for the AI: Sidekick memory, reply instructions, and "What should Sentient focus on or skip?"
    - **For Tesseract:** a short "How to file my things" box in Settings that Sync and tagging read. Example: "Never put work notes in Personal."
    - **Touches:** Settings, the prompts.

### Morning and proactive

11. **A morning view built on Insights.** Tesseract's Insights already never act without approval. Sentient shows how to make approval feel good:
    - one card per item, **at most five**;
    - a mono-caps label saying where it came from and why now;
    - a serif title in plain words;
    - one action button;
    - "read the plan", which explains in two short paragraphs exactly what will happen;
    - flick or X to dismiss.

    Candidate items: Tasks due today, memos waiting on the desktop, duplicates found, Collection suggestions (`v0.7 collection_suggestion`), and the phone Insights feed (`v0.11`). Both are on WHATS_LEFT.
12. **"Dismiss without doing it."** Sentient users asked for this (#302). Tesseract's Insights already do it, so keep it as a first-class action in any redesign.
13. **A one-time gift letter.** After the first full Sync, or a month of use, a letter about patterns across your Vault: "You've saved 40 things about Lisbon this year." It's cheap to build, warm, and gives a reason to come back.

### Capture and quick actions

14. **A global shortcut: tap to type, hold to speak.** Tesseract's phone is for capture, and the desktop has no system-wide capture yet.
    - **For Tesseract:** one desktop shortcut opens a small capture box over any app. Hold it to dictate through the local whisper-server, and the capture lands in the Inbox.
    - **Lesson from #391:** don't take over a system shortcut such as Ctrl+, or Win+anything.
    - **Touches:** Tauri global shortcuts, a small window, the transcription path.
15. **"Capture this window."** Sentient's Summarize reads the active window, including off-screen text, and opens the summary in its own panel.
    - **For Tesseract:** a shortcut that saves the current browser page or window as a Bookmark or Website Object in the Inbox, already titled and summarized.
16. **Starter chips that fill but never send.** On an empty Inbox or search box, chips such as "Find my notes about…" or "What did I save last week?" fill the box and wait. They never run on their own.

### Background work and errors

17. **A "Just processed" card.** Sentient's processing window shows the last item, what was decided ("Held back: sensitive.", "Nothing worth keeping here.") and a fading trail of what the AI is doing.
    - **For Tesseract:** the Background work panel could show the last Object processed, its new title and Tags, and kept / skipped counts, instead of only job rows.
18. **Errors that name the cause and the next step**, in calm words: "Your Mac's disk is full", "No internet connection", "Everything so far is saved; hit Retry and I'll pick up right where we stopped." Worth a pass over Tesseract's job and sync errors.
19. **Run heavy AI work when the PC is idle and plugged in.** Sentient runs every 4 hours after 4½ minutes idle, stops when you return, and has battery floors.
    - **For Tesseract:** apply this to background jobs such as embeddings, tag rebuilds and title / summary jobs. Sync itself stays user-started, because `CONTEXT.md` defines it that way. Changing that would need an ADR.
20. **Per-source health.** Sentient's biggest complaint is sources failing quietly. Tesseract's version is the phone and the WhatsApp voice-note path. One line per source, saying when it last worked and why it stopped, would prevent the same complaint.

### Onboarding and first run

21. **Make it useful before setup ends.** Sentient's Sidekick works at once. Setup is a side panel with **four reward rows that each open an example built from made-up data**.
    - **For Tesseract:** First Run could show a sample Vault (a demo Canvas, a sample Collection, a sample memo) clearly labelled "Example", while the real one is still empty or the AI models download.
22. **Practise on fake data.** Sentient teaches gestures on a made-up email ("Reply to Alex"). Tesseract could teach Filing, Pinning and Sync on a throwaway demo Canvas.
23. **Say how long the first run takes, up front.** "Your first analysis may take over an hour. You can keep using Sidekick while it runs." The same fits the first model download and the first Sync on a large Obsidian Import.

### Design

24. **Three type voices.** Sentient uses serif for the user's own things, sans for the app, and mono caps for machine labels.
    - **For Tesseract:** a serif for Object titles on cards and in the Note title, with Geist kept for chrome. Small mono caps would label the AI's metadata ("SYNCED · 2 TAGS · FORMULA 1").
    - **Needs a decision:** fonts are per app under ADR-0040, and colours live only in `tokens.ts` (ADR-0017).
25. **AI colour as jewelry.** One gradient, used only where the AI is working (Sync running, an Insight, a memo transcribing), at most one or two per screen. Everything else stays neutral, and status dots stay white unless something is wrong.
26. **One spring for everything, and retract instead of fade.** Sentient uses a single motion curve for every state change, and always honours Reduce Motion. Tesseract's canvas and panels could share one curve too.
27. **Calm status lines.** "Saved locally on this PC" beside a quiet dot is a good model for Tesseract's phone-sync pill: say what's true, and use colour only for trouble.

### Telling people about Tesseract

28. If Tesseract ever gets a landing page or a public README:
    - a working mini-app instead of screenshots (Sentient's clickable Knowledge window);
    - one short muted demo video per feature, with a progress bar;
    - two-line headlines ending in a full stop;
    - reassurance next to every AI claim: "Runs on your PC", "Nothing leaves without you".

### Lessons from their mistakes

- **Don't overstate privacy.** Sentient's "We could not read it if we wanted to" doesn't match its own engineering doc. Tesseract's ADR-0032 already states the token limits plainly. Keep doing that.
- **Ask before deleting.** Sentient's Knowledge deletes with no confirmation. Tesseract's Trash already confirms; keep that when adding new delete paths.
- **Search contents, not just names.** Sentient's Knowledge search matches note names only.
- **Never take over a system shortcut.**

---

## Sources

- Repository: https://github.com/Sentient-OS-Labs/sentient-os (commit `8d1dfb6b`, 2026-12-01), README, engineering docs and source. Full inventory with file and line citations: [repo-inventory.md](repo-inventory.md).
- Website: https://sentient-os.ai, `/privacy-core`, `/privacy`, `/team`. Page text: [source-text/](source-text/).
- YC: https://www.ycombinator.com/companies/sentient-os and the [Launch YC post](https://www.ycombinator.com/launches/WUE-sentient-os-on-device-ai-that-knows-you-and-takes-over-your-work).
- Films: https://www.youtube.com/watch?v=ULc8Rwzxb-w, https://www.youtube.com/watch?v=if5vwTbmvVw.
- Hacker News: https://news.ycombinator.com/item?id=47989158.
- Instagram: https://www.instagram.com/rishi16x/ (Commonplace).
- What couldn't be read: Reddit threads (blocked), Product Hunt (403) and video transcripts (none available). Details: [web-capture.md § Tool errors](web-capture.md#tool-errors-and-blocked-items-verbatim).
