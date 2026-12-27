# Sentient OS: repository inventory

Researched 2026-12-21 from a shallow clone of https://github.com/Sentient-OS-Labs/sentient-os
(commit `8d1dfb6b664eac9c4db064b65b48344569a86e01`, committed 2026-12-01 16:55 -0800). Nothing from the clone was built or run.

**How to read the sources.** Paths are relative to the clone root. `SOM/` abbreviates the folder
`Sentient OS macOS/`. A citation like `SOM/Vault/VaultGenerator.swift:549` points at a line in that
file at the commit above. "Doc:" means the project's own engineering note (a Markdown file kept
next to the code); those notes are written by the Sentient team and describe the code, so they are
treated here as close to code but one step removed.

**Evidence labels.**

- **[code]**: seen in Swift source, a prompt string or a UI string literal.
- **[doc]**: stated in a per-feature engineering doc inside the repo.
- **[marketing]**: stated in `README.md` or on the website, not verified in code.

The codebase is large: about 113,000 lines across Swift, JSON and docs in `SOM/` alone (excluding
`Self Tests - Temp/` and assets), plus `HostedInference/` (TypeScript relay), `supabase/`,
`Scripts/` (213 files), `Tools/LidSensorLab/` and a vendored `Vendor/LiteRTLM/`.

---

## 1. Product summary in one paragraph

Sentient OS is a macOS menu-bar app (Apple silicon, macOS 15.4+) that reads sources the user
opts into overnight, filters and summarizes each item with an on-device Gemma 4 E4B model, then has
a "frontier" model of the user's choice (ChatGPT via the Codex CLI, Claude via the Claude Code CLI,
a custom/local OpenAI-compatible endpoint, or a Sentient-hosted Claude route) write and maintain an
Obsidian-style Markdown knowledge base at `~/Sentient OS - Knowledge Base/`. That knowledge powers
four daytime surfaces that live in or around the MacBook notch: **Sidekick** (computer use with its
own cursor), **Magic Reply / Double Tap** (a drafted reply in the focused text field),
**Summarize** and **Proofread** (quick actions), plus a morning list of **proactive suggestions**
that the user approves before anything runs. [marketing] `README.md:7-9`, [doc]
`SOM/Documentation - General - README.md`.

---

## 2. Knowledge base and notes (deep section)

### 2.1 Where notes live and what they are called

- Folder: `~/Sentient OS - Knowledge Base/`, a visible folder in the home directory. [code]
  `SOM/Vault/VaultGenerator.swift:101-111` (`vaultRoot`).
- User-facing name is **Knowledge**; "vault" survives only in code. [doc]
  `SOM/Vault/Documentation - Knowledge Base (Vault).md:8-9`.
- Plain `.md` files, no proprietary format, no Sentient account needed to keep them. [doc] same
  file `:30-32`; [marketing] `README.md:157`.

### 2.2 How notes get created: the two-stage pipeline

**Stage 1: on-device triage ("the bouncer").** Each source item is read locally and sent, one at a
time, to Gemma 4 E4B running through a vendored LiteRT-LM (pinned v0.13.1). The model returns a
JSON verdict: a ~30-word third-person summary, a 3 to 6 word title, and `junk`/`sensitive` flags.
Only "survivors" are kept. [code] `SOM/Engine/Triage.swift:1-13`, `:175-212`; [doc]
`SOM/Engine/Documentation - On-Device Engine & Triage.md:52-105`.

- The file prompt opens: "You curate a user's personal knowledge base: a vault of what genuinely
  matters in their life, for their AI to draw on. You see one file at a time. Write a short summary
  of what it is, then decide whether it belongs in the knowledge base." and asks for
  `{"summary":"<~30 words: what this file is>","title":"<short 3-6 word title>","junk":<true|false>}`
  with an optional `,"sensitive":true`. [code] `SOM/Engine/Triage.swift:190-204`.
- Separate prompts per source type: file (also used for Apple Notes and SiYuan), 1:1 chat window,
  group chat window ("much stricter. Attribution is the whole game"), Apple Mail
  (classification-first, strict JSON, every privacy flag required), Apple Calendar (event as
  untrusted JSON). [code] `SOM/Engine/Triage.swift:25-34`; [doc] Engine doc `:60-82`.
- The Mail prompt quote, as an example of tone: "An incoming request is NOT a promise by the user."
  and "Old mail newly downloaded is NOT new urgency." [code] `SOM/Engine/Triage.swift` mailPrompt
  (around `:95-130`).
- `decide()` is fail-closed: unparseable reply → junk; `sensitive` → dropped; empty summary → junk;
  a regex PII backstop (US SSN, Luhn-valid card number, "passport" + 6 to 9 char code) on the
  summary or title → sensitive and dropped. [doc] Engine doc `:89-111`; [code]
  `SOM/Engine/PIIScan.swift`.
- Engine settings: GPU (Metal) for text and vision, speculative decoding on, `visualTokenBudget =
  560`, sampler topK 64 / topP 0.95 / temperature 0.15, `maxOutputTokens = 1024`, a fresh
  conversation per item, KV cache 4,096 tokens by default and 16,384 for chat windows, preemptive
  engine reload every 40 items and after 3 consecutive failures. [doc] Engine doc `:27-50`.
- Model: `gemma-4-E4B-it.litertlm`, 3,659,530,240 bytes, downloaded during onboarding from the
  `litert-community/gemma-4-E4B-it-litert-lm` Hugging Face repo with 8 parallel range requests,
  SHA-256 verified, 10 GB free-space preflight. [doc] Engine doc `:120-135`.

Survivors are stored as ephemeral `CycleNote` rows (summary, title, source kind, source id, folder
tag, item date, `reminderFlagged`) in a SwiftData store at
`~/Library/Application Support/SentientOS/IterativeCycle.store`, and wiped after each successful
full cycle. [doc] `SOM/Ingestion/Documentation - Ingestion Pipeline.md:83-100`.

**Stage 2: frontier consolidation ("the Knowledge Base Architect").** The chosen frontier model
runs agentically with file tools inside a staging directory
(`.sentientos-vault-staging-<uuid>`, a sibling of the live folder) and **writes the Markdown files
itself**. The live folder is replaced by an atomic swap only on success. [code]
`SOM/Vault/VaultGenerator.swift:113-172`; [doc] Vault doc `:44-49`. On the Claude engine the
vault leg forces Opus (`invocation.claudeModel = .opus`). [code] `VaultGenerator.swift:202`.

Each corpus line is rendered as `#N · [source] location · date` then `Title — summary`, and the
`[source]` tag is how the model decides trust. [doc] Vault doc `:91-97`; [code]
`VaultGenerator.swift:515-534` (`locSrc`). The tags, verbatim:

| Source | Tag sent to the frontier model |
|---|---|
| Obsidian vault in iCloud | `Obsidian — USER'S OWN NOTE` |
| any `.md`/`.txt` file | `<folder> — user-authored note` |
| WhatsApp | `WhatsApp · <chat>` |
| Gmail (hosted) | `Gmail — the user's email correspondence` |
| Apple Mail | `Apple Mail correspondence · locally read; sender claims are not user commitments; original message dates apply` |
| Apple Calendar | `Apple Calendar: local, privacy-filtered schedule snapshot; verify before acting` |
| Google Calendar (hosted) | `Calendar — the user's schedule / events` |
| other MCP connectors | `<name> — the user's own <name> account` |
| screenshots, photos, PDFs | the plain folder name |

### 2.3 The build prompt (first build): what defines a note

The locked prompt core is "the product of a multi-cycle eval against real data". [code]
`SOM/Vault/VaultGenerator.swift:12-14`, prompt at `:549-605`. Key verbatim passages:

- Role: "You are the **Sentient OS Knowledge Base Architect** — the cloud brain of a privacy-first
  personal-intelligence product."
- Reader: "Crucially, the **primary reader of this vault is another AI assistant.** A fresh AI
  (e.g. Claude Code, or ChatGPT/Claude via MCP) will be handed the vault's **folder skeleton — a
  recursive `ls`** ... It decides what to open **from folder and file names alone**".
- Naming: "**Names must be self-describing and specific.** `Acme Corp/Fundraising — Term
  Sheets.md`, never `Notes/misc.md`. **The tree IS the index.**"
- README: "**Write a root `README.md` FIRST** — a tight, synthesized **portrait of who this person
  is** (a few real paragraphs), then a **map of the vault**. Make a stranger AI *understand this
  human* in 60 seconds."
- Truth rule: "A confident false claim is **worse than an omission.**" ... "**Less knowledge is
  WAYYY better than wrong knowledge.**"
- Dedupe: "**Synthesize and de-duplicate, hard.** ... One note = one real concept / theme / person
  / project / event, **aggregating every related item.** Do NOT emit one note per summary."
- Size: "Aim for a **focused, high-signal vault — roughly 80–120 notes.**" ... "a few (~3)
  substantial notes are *way* better than ten tiny ones."
- Structure (hard constraints): root folders are top-level life domains derived from the user's
  data, "**at most ~10 of them.** Roots contain **only subfolders**, never notes directly"; "Every
  content note lives at depth ≥ 2. The single exception is the root `README.md`"; "No stub
  folders"; "a subfolder holds a **handful (~2–5) of substantial notes**"; "Connect the graph with
  `[[wikilinks]]`. Link by exact title; keep titles **unique**; **only link to notes you are
  actually creating**"; optional "index / Map-of-Content note at the top of a large domain".
- Style: "State facts directly as knowledge — 'The user is fundraising for their startup in SF,'
  not 'A screenshot shows…'"; "**Never use em dashes (—) in the notes you write.**"
- Output format (`agenticOutputInstructions`, `VaultGenerator.swift:608-623`): "**No frontmatter —
  no YAML header, no `tags`, no `refs`.** Every note opens directly with its `# <Title>` H1, then a
  rich markdown body", template:

  ```
  # <Title>

  <rich markdown body — use [[Other Note Title]] wikilinks freely to connect the graph.>
  ```

So the note schema is: **no frontmatter, one H1 title, free Markdown body with headings and
bullets, `[[wikilinks]]` by exact title, path `Domain/Subfolder/Specific — Topic.md`**. There are
**no fixed note types** (no people/project/plan templates in code); the README and prompt name
people, projects, places, relationships, money, logistics and history as things to discover, and
the model invents domain folders per user. [code] `VaultGenerator.swift:578-596`. Marketing
describes the result as "connected notes about your people, projects, plans and preferences".
[marketing] `README.md:127`.

### 2.4 The update prompt (nightly merge): dedupe, merge and update rules

`VaultCloud.updatePrompt` is fed the current skeleton (a recursive `ls` of `.md` paths) plus
"today's survivors". [code] `SOM/Vault/VaultCloud.swift:445-526`. Verbatim rules:

- "**You are the second sieve — not every item deserves the vault.** ... A run where nothing is
  worth merging is a perfectly good run; reply \"0\"."
- "**Explore only the notes you need.** ... do not re-read the whole vault."
- "For roughly 90% of worthwhile items the right move is editing the info into a relevant EXISTING
  note; creating a NEW note (or, very rarely, a new folder) is right in maybe ~5% of cases".
- "after six months of nightly merges this vault must still be tight and navigable".
- "**Never delete notes wholesale**, never reorganize folders, never rename existing notes (links
  point at them). Keep every `[[wikilink]]` intact".
- "**Synthesize, don't append-dump.** Work an item into the narrative of its note — update facts,
  extend timelines, collapse redundancy."
- "If today's items genuinely change who the user is or what they're up to, update the root
  `README.md` portrait — otherwise leave it untouched."
- `writingstyle.md` must not be read, summarized, edited, renamed, deleted or copied.
- Calendar: refresh schedule claims from the newest snapshot across all corpus parts; "Missing
  summaries never establish deletion or free time."

The same update prompt folds slices 2..N of a large first build into staging. [doc] Vault doc
`:61-73`. The corpus is sliced to 700 KB per part on ChatGPT (280 KB remote / 130 KB local on a
custom endpoint) to stay under Codex's ~1 MiB per-turn cap. [doc] Vault doc `:63-69`.

### 2.5 Safety nets around the swap

- **Freshness check**: a SHA-256 fingerprint over every note's `relpath|size|mtime` is taken
  before the run; if the user edited a note in the Knowledge editor during the run, the swap is
  aborted and the items retry next cycle. [code] `VaultGenerator.swift:174-192`; [doc] Vault doc
  `:51-59`.
- The nightly update is skipped while the Knowledge editor has unsaved edits
  (`VaultActivity.editorBusy`). [doc] Vault doc `:55`.
- `VaultValidation` (applied on the Sentient-hosted backend) rejects a staged vault that is too big
  (2 MB per file, 64 MB total, 2,000 files, 512 dirs, depth 16), contains links or non-regular
  files, lacks a non-empty `README.md`, or shrinks below 20% of a substantial prior vault. User
  copy: "The new knowledge base removed too much existing knowledge. Your original knowledge base
  was kept." [code] `SOM/Vault/VaultValidation.swift:9-50`, `VaultGenerator.swift:160-162`.
- Usage-limit resume: a persisted `ResumeToken` (session id, staging path, fingerprint, next slice)
  survives app restarts. Error copy: "Your AI hit its usage limit; try again later and the run
  resumes where it left off." [code] `VaultGenerator.swift:44-96`.
- First analysis only "counts" once a non-empty `README.md` exists. [doc] Ingestion doc `:73-75`.

### 2.6 Sources that feed notes

All new installs start with every source **off**; first setup requires **three usable selected
sources**. [doc] `SOM/Sources/Documentation - Sources - Local (...).md:36-55`.

**Local, read on-device (Stage 1 via Gemma):** [doc] Local sources doc; [code] `SOM/Sources/*`.

- **Files**: Downloads, Desktop, Documents or custom folders; extensions `pdf doc docx md txt png
  jpg jpeg heic`; first 3 PDF pages, text capped at 8,000 chars, images downsized to 768 px.
  Screenshots deliberately kept; camera-roll names (`IMG_`, `PXL_`, `DSC`) rejected; `.git`, code
  projects and datasets pruned; Obsidian and Logseq vaults always kept. Caps: 300 files per
  directory, newest 1,000 per root, 1-year cutoff on Downloads, depth 3. Keyed on date added, so
  edits are not reprocessed. (doc `:89-107`)
- **WhatsApp** (`ChatStorage.sqlite`) and **iMessage** (`chat.db`): per opted-in chat, as
  12,000-byte "conversation windows", last 90 days, newest 100,000 messages; tapbacks and hidden
  chats filtered. Names resolved from the AddressBook SQLite without a Contacts prompt. (doc
  `:75-133`)
- **Apple Notes** (`NoteStore.sqlite`, gzip + protobuf decoded by hand): newest 1,000, locked and
  deleted notes skipped, keyed on creation date so an edited note is not re-summarized. (doc
  `:135-144`)
- **SiYuan** notebooks (`.sy` JSON → Markdown, including database blocks). (doc `:146-154`)
- **Apple Mail** (Envelope Index + downloaded bodies; no attachments, no HTML execution; junk,
  trash, drafts and bulk mail excluded; 600 messages per pass). (doc `:156-175`)
- **Apple Calendar** via EventKit: last 7 days + today + next 30 days, rewritten as a full
  snapshot every run, attendees and conferencing URLs omitted. (doc `:177-206`)
- All database reads use a WAL-safe temporary copy deleted immediately after extraction. (doc
  `:70-73`)

**Hosted, read by the frontier model through the user's own account connectors (no Gemma
stage):** Gmail, Google Calendar, Google Drive, Slack, Notion, Granola, Outlook Mail, Outlook
Calendar. [code] `SOM/Cloud/ConnectorRegistry.swift:83-155`. Gmail's first read is the last month
as 4 weekly calls in parallel; Calendar's is the last year as 12 monthly calls, past events only;
each window becomes one summary (`{thread_count, notable, has_action_items, summary}`). Reads use
the cheapest tier (`gpt-6-luna` on Codex, `claude-haiku-5-5` on Claude). [doc]
`SOM/Sources/Documentation - Sources - Cloud (Gmail, Calendar).md:77-95`, `:130`.

**Not a source:** YouTube is not ingested into knowledge; it appears only in Summarize, which
fetches native transcripts via Supadata. [marketing] `README.md:165`. No manual "clip to
knowledge" path, browser history or screen recording feed exists; the FAQ says it "learns from the
sources you enable, rather than continuously recording your screen". [marketing] `README.md:226`.

### 2.7 When it runs (the 3 AM cycle)

- Default overnight time 3 AM local (`dbg.scheduler.minutes`), wakes a plugged-in Mac even with the
  lid closed through a root wake helper, then lets it sleep. [doc]
  `SOM/Views/Settings/Documentation - Settings.md:169-172`; [marketing] `README.md:119-133`.
- Plugged-in idle continuation: every 4 hours, after 270 s of idle, suspended by active use. [doc]
  Ingestion doc `:203-210`.
- Full cycle order: on-device read → knowledge base build/update → mirror push → "gift" letter →
  proactive suggestions → wipe the summaries. A failed tail keeps summaries for retry. [doc]
  Ingestion doc `:169-174`.
- Per-source 60-minute budget per run; per-item 30 s extraction timeout. [doc] Ingestion doc
  `:114-116`.
- "Analyze Now" on Home runs the same cycle on demand. [marketing] `README.md:295`.

### 2.8 The Knowledge window: reader, editor and constellation

The Knowledge page is a page inside the main window, opened from Home's Knowledge pill and at the
end of onboarding. Two faces over the same folder, switched with toolbar "doors" or ⌘⇧G; Esc leaves
the sky. [doc] `SOM/Views/Knowledge/Documentation - Knowledge Window (...).md:1-13`.

**Constellation View (default face).** [doc] same file `:7`, `:67-93`; [code]
`SOM/Views/Knowledge/Graph/*`.

- Every note a star sized by wikilink degree, twinkling on a stable per-note phase; every resolved
  `[[wikilink]]` a thread; top-level folders become hue-tinted labeled constellations; the root
  README is the sun (the notch's spinning logo).
- Physics: spring threads, pairwise repulsion, per-constellation ring anchors, pinned root, heavy
  damping ("stars glide, never boing"); dragging a star reheats its neighborhood.
- Rendering: parallax stardust, constellation watermarks, a center "breath", threads, "photon
  pulses (a synapse firing every ~5 to 8 s)", zoom-gated collision-aware labels; no per-frame blur.
- Interactions: hover ignites the star and dims others (neighbors at 0.75), hover card with title,
  domain and preview lines; click opens the note in the reader; Back walks the wikilink trail and
  one more Back returns to the sky with that star glowing for ~2.6 s; two-finger pan,
  pinch/wheel/⌘-scroll zoom at cursor.
- "Changed in the last 36 h" stars shimmer in `Theme.dawnCyan`, with a hover tag "Changed last
  night"; a guard stops a full rebuild from shimmering the whole sky. [code]
  `Graph/NightSkyView.swift:211`; [doc] `:48`.
- HUD strings: "Constellation View", "Your life, from above.", "<n> notes · <n> threads · <n>
  constellations", "Private by design." Empty state: "Your sky is still forming." / "Once Sentient
  has read your life, every note becomes a star." [code] `Graph/NightSkyView.swift:91-121`.
- First entrance: stars glide in from beyond the rim after a cancellable 500 ms gate; Reduce
  Motion skips it. [doc] `:21-28`.

**Reader and editor ("an Obsidian-style split view").** [doc] `:54-65`; [code]
`SOM/Views/Knowledge/KnowledgeView.swift`.

- Sidebar: pinned "Overview" (the README), "Search notes" field (matches **note names only**, not
  content: `allNotes.filter { $0.name.localizedCaseInsensitiveContains(search) }`,
  `KnowledgeView.swift:480-482`), disclosure folders, header "+" and folder-hover "+", right-click
  New Note / New Folder / Reveal in Finder / Move to Trash.
- Reader toolbar: Edit ("Edit this note"), Move to Trash (hidden for Overview), icon-only Reveal in
  Finder, "Use with your AIs" (popover: "Optionally connect this knowledge base to ChatGPT, Claude,
  or another AI."), and a Reader/Constellation door. [code] `KnowledgeView.swift:654-726`.
- Rendering: a hand-rolled Markdown subset (H1 to H3, paragraphs, `- ` bullets, `---`, fenced code,
  box-drawing trees, inline bold/italic/code/links); `[[wikilinks]]` as sky-blue links, unresolved
  ones dim and inert; YAML frontmatter stripped on read; first H1 becomes the title. [doc] `:46-47`.
- **Editing**: Edit opens the raw file in a plain `TextEditor`; Save writes atomically. Leaving with
  unsaved edits raises "You have unsaved edits" / "Save your changes to this note, or discard
  them?" with Save / Discard / Cancel. [code] `KnowledgeView.swift:112-117`.
- **Create**: new notes seeded with `# Title`, open straight into edit; a system alert asks "Note
  name" / "Folder name". **Delete** moves notes and folders to the macOS Trash with **no confirm**.
  [doc] `:64`.
- Sync status line at the sidebar head: "Saved locally on this Mac" when sharing is off; "Synced to
  Cloud MCP" / "Will sync soon" / "Syncing to Cloud MCP" with an "Encrypted" tag when on, behind a
  calm white dot "never colored". [code] `KnowledgeView.swift:547-563`; [doc] `:65`.
- Empty states: "No knowledge base yet" / "Your knowledge will appear here after analysis. You can
  use Sidekick while it is being built."; "Select a note". [code] `KnowledgeView.swift:758-761`.
- "Starlight" scheme: OLED-black reading pane, moonlit-slate sidebar, `#8ea6ff` periwinkle accent,
  `#6fb6ff` sky-blue wikilinks; serif only for note names (reader title, headings, hover cards,
  star labels), SF for chrome. [doc] `:85-93`.

**Correcting and deleting.** The FAQ: "Open the Knowledge window to read, correct or remove notes,
or edit the Markdown files yourself." [marketing] `README.md:249`. There is no per-fact "this is
wrong" feedback, no note history/versions, and no way to tell the nightly merge "never learn X"
other than editing or deleting the file and turning the source off (observed absence in
`KnowledgeView.swift` and Vault code; inference).

### 2.9 `writingstyle.md` (Magic Reply's voice file)

- A **one-time snapshot** of the user's own sent messages from explicitly selected 1:1 iMessage and
  WhatsApp chats and connected Gmail/Outlook sent mail (groups and incoming messages excluded;
  Apple Mail not used). Not refreshed continuously. [doc] Vault doc `:18-28`; Local sources doc
  `:64-68`.
- Format: each sample under a `To NAME (medium)` line, samples separated by blank lines, up to three
  recipient names then "and N more". [code] `SOM/Vault/WritingStyle.swift:199-214`.
- Published once with mode `0600`, never overwrites a user's file (including a deliberately empty
  one), restored into every staged vault before a swap. [code] `WritingStyle.swift:216-240`.
- Hidden from the Knowledge tree, search and graph; opened via **Settings → Magic Reply → Show
  writing examples in Finder**, with **Collect examples** to retry. [doc] Knowledge window doc
  `:37-39`; Settings doc `:114-117`.

### 2.10 Sharing knowledge with other AIs (MCP)

**Local:** other tools can read the Markdown folder directly. [marketing] `README.md:302`. Inside the
app, Sidekick and proactive research get the vault through app-owned loopback MCP servers
(`LocalMCPServer`, `HostedVaultToolServer`) with bearer tokens. [code]
`SOM/Cloud/LocalMCPServer.swift:1-30`, `SOM/Cloud/ClaudeCLI.swift:699-701`.

**Cloud MCP mirror (opt-in, off by default).** [doc] `SOM/Cloud/Documentation - Cloud - MCP Mirror.md`.

- One random password (18 bytes, base64url) in the Keychain; `userID` and the AES-256 key are both
  derived by HKDF-SHA256; share URL `https://mcp.sentient-os.ai/u_<userID>/p_<password>/mcp`. No
  accounts. (`:20-36`)
- `push()` zips the whole folder (including `writingstyle.md` and user-added files) and encrypts it
  with AES-256-GCM (AAD = userID) before upload; whole-blob replace. Pushes after each cycle, 30 s
  after the last editor change, at launch, and from Dev Tools. Each push renews a 30-day lease.
  (`:41-70`)
- Server (separate open-source repo `sentient-os-mcp`, FastAPI + FastMCP on Render) exposes **two
  tools only**: `get_structure` (tree + README portrait) and `get_files` (50 paths per call, 256 KB
  cap, "did you mean" on misses). Decrypts in memory per request; access log stores salted-hashed
  paths. (`:86-94`)
- Coached system prompt the user pastes into ChatGPT/Claude: "You have access to the user's
  personal knowledge base through the Sentient OS MCP ... call `get_structure` ... Then call
  `get_files`". [code] `SOM/Cloud/MirrorClient.swift:96-106`.
- Setup UI is `ConnectAIsView`: a consent veil with a "Yes, use the cloud MCP" glow button, then
  per-AI tabs (ChatGPT three video steps, Claude two, "Other AIs" text-only), the masked link with
  Copy, the system prompt with Copy, and a Stop & Delete Cloud Copy action. Live stats: notes read
  and tool calls in the last 24 h. [doc] MCP Mirror doc `:104-111`, `:72-81`.

### 2.11 Reset

Settings → System → Reset wipes the cycle store, deletes the knowledge folder, clears proactive
traces and counters, requests cloud-copy deletion, and rewinds to the start of onboarding; it keeps
the mirror password, source selections, model choice and wake helper. [doc] Ingestion doc
`:176-190`.

### 2.12 What Sentient's knowledge base does not do (relevant gaps for Tesseract)

Observed absences in code, so these are inferences from what is there, not marketing claims:

- No manual capture path into knowledge (no quick note, voice memo to knowledge, web clipper or
  share sheet). Users can only hand-write notes in the editor.
- No full-text search, no tags, no backlinks panel, no canvas, no attachments or images in notes.
- No typed schema (person/project), no frontmatter, no per-note provenance (which source item
  produced which sentence) in the written notes.
- Knowledge only updates in a batch cycle (nightly or idle), not live.
- The vault is shaped for an AI reader first ("The tree IS the index"), capped at ~80 to 120 notes.

---

## 3. Surfaces inventory: windows, pages, panels and sheets

The app is a menu-bar app with one main window. Settings and Knowledge are **pages inside the main
window**, not separate windows. [doc] `SOM/App/Documentation - App Shell.md:15-24`.

| Surface | Kind | Where | What the user sees and does |
|---|---|---|---|
| Home | Main window (`id: home`), dark only, hidden title bar, 1100×820 default | `SOM/Views/HomeView.swift`, `SOM/Views/RootView.swift` | Hour-aware greeting ("Good morning" / "Good afternoon" / "Good evening"), top nav (Agents, Analysis, Knowledge, gear), proactive "For You" card spread or the Sidekick conversation, shared glass composer "What can I take off your hands?". [code] `HomeView.swift` strings |
| Personal-setup panel on Home | 360 pt right sidebar until setup is done | `SOM/Views/HomePersonalSetup.swift` | "Your personal context starts here." / "Connect three sources, then choose when Sentient builds your knowledge. Sidekick is ready to use now." / "Finish setup"; four reward rows (Double Tap, Proactive Intelligence, Knowledge base, Personal Sidekick) open labeled synthetic Examples. [code]; [doc] Views doc `:51-82` |
| Starter suggestions | Chips above the composer | `HomeView.swift` | Fill the draft, never submit: "Find subscriptions to cancel", "Catch missed follow-ups", "Research a purchase", "Prep my next meeting", then rotate in "Plan my trip", "Catch me up". [doc] Views doc `:84-93` |
| Proactive card spread | Cards with four lives: sealed envelope → offer → working → done | `SOM/Views/BriefingCard.swift`, `Briefing.swift` | Mono-caps kicker `METHOD · TARGET`, serif title, preview, LLM-written CTA, "read more"; hover X to dismiss, flick to dismiss; 2 or 3 columns, pager. [doc] Views doc `:122-150`, `:268-276` |
| Letter view | Expanded card | `HomeView.swift` (`LetterView`), `LetterBody.swift`, `PlanEditor.swift`, `LetterPaper.swift` | Editable **To:** and **Subject** rows, editable body or numbered step plan; corner status "Editable → Saving… → Saved" (300 ms debounce); research notes on dog-eared paper; gift letter with **Save to Desktop** PNG. [doc] Views doc `:239-247` |
| Sidekick conversation | Main-window chat | `SOM/Views/Sidekick/*` | One continuous chat; "Worked for…" work disclosure with app icons and step durations; hover Copy/Reply; time dividers after 30 min; "Clear chat…" with confirm ("Stop and clear chat" while live); ⌘F search. [doc] Views doc `:174-216` |
| Agents popover | Popover from top nav | `SOM/Views/AgentsPopover.swift` | Lists running Codex and Claude Code agents with a per-agent switch "Let Sentient manage …"; states "No agents running.", "Managing your agent.", "Needs you.", "Testing it for real"; "Connect Claude Code" installs hooks. [code] `AgentsPopover.swift:155-335` |
| Analysis popover | Popover from top nav | `SOM/Views/HomePopovers.swift` | Things understood, vault counts, "Analyze Now" / "Start now" / "View progress" / "Resume Analysis", Last run / Next run, "Overnight on battery" switch, source chips. [code]; [doc] Views doc `:280-289` |
| Processing window | Own window | `SOM/Views/ProcessingView.swift`, `ProcessingWindowView.swift` | "Loading on-device model" → "Analyzing your sources" with kept/junk counts and a "JUST PROCESSED" card (QuickLook thumb, verdict pill; sensitive shows "Held back: sensitive.", junk "Nothing worth keeping here.") → "BUILDING YOUR KNOWLEDGE" / "UPDATING YOUR KNOWLEDGE" with a fading "THINKING" trail → "Analysis complete". "Pause Analysis". [code] `ProcessingView.swift` strings |
| Knowledge page | Page in main window | `SOM/Views/Knowledge/*` | See §2.8. |
| Settings page | Page in main window, 9 panes | `SOM/Views/Settings/*` | See §4. |
| Connect your AIs | Own window (`connect-ais`) | `SOM/Views/ConnectAIsView.swift` | Consent veil "Connect your AIs?" → tabs ChatGPT / Claude / Other AIs with looping tutorial clips (`Media/connect-*.mp4`), masked link + Copy, system prompt + Copy. [doc] Views doc `:329-334` |
| Personal setup | Own window (`personal-setup`) | `SOM/Views/Onboarding/PersonalSetupView.swift`, `OnboardingReadyView.swift`, `AnalysisTimingSheet.swift` | "Connect your world" / "Choose at least three sources to give Sentient personal context. You can add more later."; then the background-setup sheet "Keep your knowledge up to date" requiring the wake helper and launch at login. [code] |
| Notch overlay | Non-activating `NSPanel` at the bezel | `SOM/Notch Magic/NotchWindowController.swift`, `NotchView.swift` | See §5. |
| Summary reader | Floating reading panel(s), 560×500, one per request | `SOM/Summarize/SummaryView.swift`, `SOM/Views/ReadingPanel.swift` | Streaming Markdown summary, **TL;DR:** then `---`, Copy, source chip ("Read text", "Read offscreen text too", "Fetched video transcript"). [doc] Summarize doc `:50-66`, `:86-94` |
| Computer-use gate | One-time setup window | `SOM/Views/Permissions/ComputerUseGate*.swift` | "One-time setup" / "Let Sidekick use your computer" with Grant buttons. [doc] Permission doc `:33-38` |
| Floating permission guide | Borderless panel following System Settings | `PermissionGuide.swift`, `PermissionDragPanel.swift`, `SettingsWindowTracker.swift` | A draggable Sentient `.app` card to drop into the privacy list (adapted from PermissionFlow, MIT). [doc] Permission doc `:5-31` |
| Notch calibration | Own window | `SOM/Views/Settings/NotchTouchCalibration.swift` | "Fine-tune your touch": quiet baseline, five taps, two finger passes. [doc] Physical tap doc `:40-52` |
| Update gate | OLED full-screen overlay | `SOM/Updates/UpdateGateView.swift` | Mandatory Update / Quit only when a silent install fails; info card "Checking…", "You're up to date", "Couldn't check". [doc] Updates doc |
| Uninstall sheet | Sheet | `SOM/Views/Settings/UninstallView.swift` | "Before you go." / "Something here didn’t land for you, and we would love to hear what. We read every note." manifest, "Keep Sentient" / Uninstall, Email the founders. [code] |
| Menu bar extra | `MenuBarExtra`, orb template icon | `SOM/Views/MenuBarView.swift` | "Open Sentient OS", "Sidekick is ready" or status line + "View analysis progress", "Finish personal setup…", "Check for Updates…", "Version …", "Quit Sentient OS". [code] `MenuBarView.swift:17-39` |
| Dev Tools | DEBUG-only cockpit and windows | `SOM/Views/Dev/*` | Proactive execute, overnight, hotkey lab, Agent Watch bench, summaries. [doc] Dev doc |

**Dock policy:** Dock icon only while the home window is open or computer-use setup is pending;
otherwise `.accessory` (menu-bar only). [doc] App Shell doc `:12`.

### 3.1 Onboarding (first launch)

[doc] `SOM/Views/Onboarding/Documentation - Onboarding.md`; [code] `SOM/Views/Onboarding/*`.

1. **Step 0, the film and native lessons.** An embedded website film (a restaurant story), then
   native lessons: the Sidekick invitation "One more thing. Meet Sidekick." with a physical
   notch-tap cue ("Tap your notch with your finger" / "Just to the left of your camera." / "Touch
   gently, then lift your finger.") or a keyboard fallback; inert Take Over and Magic Reply demos on
   a fictional email ("Reply to Alex"). A wrong left-⌘ tap sweeps the brand spectrum across the
   word "right". Canvas 1100×820, scaled to ~80% on small displays.
2. **Step 1, choose your frontier model.** ChatGPT (Codex login), Claude (Claude Code login), a
   custom endpoint (Test & Select vision probe), or "Sentient hosted usage" ("No subscription
   needed. Up to 60 active Sidekick minutes a day."). [code] `OnboardingHostedUsageButton.swift:21-27`.
3. **Required email popup** after 2 s on the model screen: "What’s your email?" / "Your email is
   only saved for the founders to reach out for feedback. We never spam you.", with an optional YC
   company welcome ("From your fellow YC founders."). [code] `OnboardingEmailPrompt.swift`,
   `OnboardingCompanyWelcome.swift`.
4. Telemetry consent and privacy-policy links on the model step (`OnboardingTelemetryConsent.swift`).
5. Home opens. Personal setup (sources, wake helper, launch at login, first analysis) is **optional
   and deferred**; Sidekick works immediately.

Model download copy: "Downloading your AI" / "Sentient's on-device model is what reads your life
privately, right on this Mac. One-time download; your analysis starts the moment it lands." [code]
`OnboardingModelDownloadView.swift:37-40`. First-analysis copy: "Your first analysis may take over
an hour. You can keep using Sidekick while it runs." [code] `AnalysisTimingSheet.swift:30-31`.

---

## 4. Settings: every pane and setting

Sidebar groups App / Personalization / Support, nine panes, an About footer with "Invite friends",
the version, and a gold-heart "Open source on GitHub" link. [code]
`SOM/Views/Settings/SettingsView.swift:16-49`, `:123-153`; [doc] Settings doc.

| Pane (SF Symbol) | Settings and controls |
|---|---|
| **Notch & Shortcuts** | "Shared shortcut key" (Right ⌘ / Right ⌥ / Other…; "Tap to open quick access, hold to speak, or double-tap for Magic Reply."); "Touch your notch!" with "Open quick access with a physical tap"; "Second tap" action (Close notch default, Take Over, Magic Reply, Summarize, Proofread); "Tap sensitivity" Gentle / Standard / Firm; "Calibrate…"; "Open quick access by mouse clicking the notch"; "Show quick-access bar on external displays"; "Compact notch mode". [code] `NotchShortcutsPane.swift`, `ShortcutSetting.swift`, `SOM/Notch Magic/NotchPreferences.swift` |
| **AI Models & Accounts** (`cpu`) | Main AI vs Magic Reply sections; provider capsules (ChatGPT, Claude, OpenRouter, LM Studio, Custom, Sentient hosted); sign-in panels, plan chip, base URL / model / reasoning / API key, Test & Select. [doc] Settings doc `:83-103`; BYOM doc |
| **Knowledge Sources** (`tray.full`) | Groups: Email & Calendar (Gmail, Google Calendar, Apple Mail, Apple Calendar, Outlook), Messages (WhatsApp, iMessage pickers with "Show unsaved numbers"), Apps & notes (Apple Notes, SiYuan, Notion, Granola, Slack, Google Drive), Folders (Desktop, Downloads, Documents, custom). Per-source FDA explanation, "Stop reading". [doc] Settings doc `:54-81` |
| **Sidekick** (`sparkles`) | Editable instructions/memory ("Sidekick learns your preferences as you work. Edit its instructions anytime."), Speed vs Intelligence slider (Faster / Medium / Smarter). [code] `ProactivePane.swift`; [doc] Settings doc `:121-128` |
| **Magic Reply** (`touchid`) | Keyboard illustration, reply instructions ("Saved automatically for every reply."), "Show writing examples in Finder" / "Collect examples", drafting provider (covered Sentient route, OpenAI, OpenRouter, Ollama, LM Studio, compatible), API format (Chat Completions / Responses), model. [code] `DoubleTapPane.swift` |
| **Overnight & Suggestions** (`moon.stars`) | "Automatic analysis" ("While plugged in, analysis starts every four hours when you’ve been away for 4½ minutes..."), "Overnight time" (default 3 AM), Setup & requirements disclosure, "Morning suggestions" instructions ("What should Sentient focus on or skip?"), notification permission. [code] `OvernightPane.swift` |
| **Knowledge Sharing** (`antenna.radiowaves.left.and.right`) | Embedded `ConnectAIsView`; "Your knowledge lives locally on this Mac." + "Open folder". [code] `ShareKnowledgePane.swift` |
| **System** (`gearshape`) | Updates ("Check for updates"), Privacy ("Share crash reports", "Share extended usage analytics", "Privacy policy"), Danger zone ("Reset Sentient…" → "Erase everything Sentient has learned?", "Uninstall…"). [code] `SystemPane.swift` |
| **Permissions & Help** (`checkmark.shield`) | Startup (Launch at login), Permissions (missing first; "Granted permissions" and "Optional permissions" disclosures), Troubleshooting ("Needs attention"), "Test & repair computer use", Help (Report an issue, Export support file). [doc] Settings doc `:179-220` |

---

## 5. Notch UI, keyboard shortcuts and gestures

### 5.1 Inputs

| Input | Result | Source |
|---|---|---|
| Tap the Sidekick key (right ⌘ default; right ⌥ or any single modifier) | Opens the notch type field (after the double-tap interval) | [doc] Sidekick General `:51-60`; [code] `SidekickHotkeyMonitor.swift` |
| Hold the Sidekick key 250 ms | Dictation (ElevenLabs Scribe realtime); release sends | [doc] Sidekick General `:10`, `:250-269` |
| Double tap the Sidekick key within 0.35 s | Magic Reply into the focused field | [doc] Double Tap doc `:83` |
| Click the notch | Type field; hover gives a trackpad haptic tick (`.alignment`) and a +22 pt / +3 pt swell, no glow | [doc] Notch visual `:36-46`; [code] `NotchWindowController.swift:752` |
| Hold the notch 250 ms | Dictation; release more than 48 pt away keeps a draft | [doc] Notch visual `:166-170` |
| Physical finger tap near the camera | Opens quick access; second tap = chosen action; fuses ambient light, accelerometer, gyroscope and lid angle; 300 ms debounce | [doc] Physical tap doc |
| ⌘, (global) | Summarize the active window (overrides the macOS Settings convention; see issue #391) | [doc] Summarize doc `:1-6` |
| ⌘. (global) | Proofread the selection in place | [doc] Proofread doc |
| ⌘⇧G | Toggle Constellation / Reader | [doc] Knowledge doc `:11` |
| ⌘F | Search the conversation | [code] `HomeView.swift:401` |
| Esc | Local only: dismiss notch input, leave the sky, close readers | [doc] Notch visual `:31` |
| Notchless / external displays | Slim frosted 72×6 pt menu-bar handle with a blurred wallpaper crop | [doc] Notch visual `:147-181` |

No keyboard `CGEventTap`; only `NSEvent` `flagsChanged` global monitors ("Keyboard-class
`CGEventTap`s are TCC-radioactive"). [doc] Notch visual `:115`.

### 5.2 Notch phases and visuals

`NotchPhase`: `hidden · opening · listening · transcribing · typing · running · finishing(outcome)
· notice(message)`. [doc] Sidekick General `:48-49`.

- Typing surface ("V3 / Lumen"): prompt "What can I take off your hands?", action row **Take Over**
  (black raised surface with a lit cursor) · **Magic Reply** (unboxed, fingerprint mark, underline on
  hover) · **Summarize** · **Proofread** (quiet chips showing ⌘, and ⌘.). [doc] Notch visual `:570-597`.
- Startup caption: one of 30 phrases, for example "Thinking it through…", "Gathering the threads…",
  "Warming up the gears…", "Sidekick is thinking…"; Take Over uses "Taking it from here…". [code]
  `SOM/Notch Magic/SidekickStartupCopy.swift`.
- "Remembering" state while the agent reads the knowledge folder (held ≥1.5 s so the bloom
  completes). [doc] Sidekick General `:183-189`.
- Working: a 56 pt island row with the app icon plus a Sentient badge, app name, action subtitle and
  Stop; clicking the body raises the window Sidekick is working in. [doc] Notch visual `:441-462`, `:516-527`.
- Completion: "All set" for 1.15 s with a pastel check and an 850 ms lower-edge sweep, then a
  retract into the cutout (never a fade). [doc] Notch visual `:549-568`, lesson 11.
- Light: physical-notch line glow with a 1.4 pt core on a 12 s blue/violet/rose/amber cycle; thinking
  underlight of three ribbons on a 3.6 s cycle; one spring (`response 0.52, damping 0.72`) for phase
  geometry, Reduce Motion 0.24 s ease. [doc] Notch visual `:78-79`, `:189-195`, `:421-429`.
- `SpinningLogo`: 13 s per turn idle (30 Hz), 2 s while running (60 Hz). [doc] Sidekick General `:197-200`.
- Inline replies to Sidekick questions inside the notch, plus "Open in Sentient". [doc] Sidekick
  General `:210-217`.

---

## 6. Other features

### 6.1 Sidekick (computer use with its own cursor)

- Every request goes to one main agent (`FrontierRun.runAgentCommand`) that picks connector, web
  and computer tools itself; screenshots of every display are attached at fire time. [doc] Sidekick
  General `:166-178`, `:271-281`.
- All backends use **native OpenAI computer-use tools through `codex exec`**; Claude subscriptions
  infer through a local `ClaudeSubscriptionBridge`. [doc] Sidekick General `:322-323`.
- Model tiers by the Speed slider: paid ChatGPT GPT-6.1 Terra/low, GPT-6.1 Sol/low, GPT-6
  Astra/low; Free/Go GPT-6 Luna; Claude Sonnet 5.5/low, Opus 5.5/low, Opus 5.5/medium. [doc]
  Sidekick General `:174-176`.
- One task at a time (app-wide lock); STOP always visible; no per-click confirmation once handed a
  task. [marketing] `README.md:274-281`.
- Durable conversation in `Application Support/SentientOS/Sidekick/Conversation.sqlite`; editable
  Markdown memory `SidekickMemory.md` shared by the agent and Settings; background compaction of
  older turns. [doc] Conversation Backend doc `:21-70`.
- Agent tools include `message_user`, `ask_user`, `magic_reply`, `summarize_screen`,
  `proofread_text`, `describe_task_usage`. [doc] Sidekick General `:91-106`, `:300-304`.

### 6.2 Magic Reply / Double Tap

See also §2.9. Default route: GPT-6.1 Sol via the OpenAI API with Zero Data Retention, covered by
Sentient through a relay. Request = screenshot of the display under the pointer (≤2,000 px long
edge) + **the knowledge base packed within a byte budget, README first, then notes in path order**
+ writing examples + instructions. The draft is pasted with ⌘V, never sent; 30 s deadline;
`NOT_A_MESSAGE` → "Couldn’t find a reply box. Use Magic Reply to respond to a message or email.";
before analysis: "Finish Sentient setup and analysis to use Double Tap." beside the mouse for 3 s
with a caret swirl. [doc] Double Tap doc `:29-112`. Release 3.2.9 adds a text outline of the loaded
browser page. [marketing] release notes 3.2.9.

### 6.3 Proactive intelligence (morning suggestions)

[doc] `SOM/Proactive/Documentation - Proactive Intelligence.md`.

- Part 1, the judge: hermetic, summaries only, last 7 days + live calendar block + user
  instructions → up to 8 ranked `ActionItem`s. (`:58-63`)
- Part 2, research and prepare: read-only, verifies against the vault, Gmail, web and calendar;
  stages **at most 5** cards ("scarcity is taste") with verbatim `prepared_content`, recipient,
  LLM-written button text and a review note. Methods: `gmail`, `calendar`, `computer`, `research`.
  Never fires; write tools are stripped. (`:65-82`)
- Part 3 fires only on the user's click: the card becomes a Sidekick chat request "Do this for me."
  with the reviewed draft as reply context. (`:132-146`)
- Planning uses GPT-6 Sol high on paid ChatGPT, GPT-6 Luna on Free/Go, Claude Opus 5.5. (`:15-16`)
- **Gift letter**: a one-time "letter from Sentient" about cross-life patterns, with `✦` bullets and
  a "-- Your Sentient" sign-off, shown as a wax-sealed envelope card "A GIFT FROM YOUR SENTIENT /
  For You". (`:109-119`; asset `readme-morning-home.jpg`)

### 6.4 Take Over, Summarize, Proofread, voice

- **Take Over**: the primary notch action; starts Sidekick on the visible task with the originating
  app/window as context. Since 3.2.8 it can hand a Codex/Claude Code session to Agent Watch. [doc]
  Sidekick General `:77-82`; [marketing] release 3.2.8.
- **Summarize** (⌘,): the Accessibility tree including offscreen text + one window image → relay →
  GPT-6.1 Terra (Fast, low effort, `store: false`); YouTube via Supadata native transcripts; one
  window per request so results can be compared side by side. [doc] Summarize doc.
- **Proofread** (⌘.): copy the selection, correct via the relay, verify the selection is unchanged,
  paste back with a normal ⌘V; Copy fallback; 12,000-byte cap. [doc] Proofread doc.
- **Voice**: ElevenLabs Scribe realtime via a Cloudflare relay issuing single-use tokens; the shipped
  config sets `SCRIBE_ZERO_RETENTION=false`. [doc] Sidekick General `:337-345`.

### 6.5 Agent Watch (new, not in the README)

Home's **Agents** dropdown lists running Codex and Claude Code agents; a switch hands one to
Sentient. A supervisor model reads the knowledge base and the agent's chat, infers the user's goal,
answers the agent's questions, approves or declines permission requests, sends the next
instruction, and requires a "test round" before accepting "finished". It installs hooks into Claude
Code's settings. Notifications: "Sentient answered …", "Sentient allowed an action for …",
"Sentient paused …". Unlocked after personal setup. [code] `SOM/Agents/AgentRegistry.swift:1-25`,
`SOM/Agents/AgentSupervisor.swift` header, `SOM/Agents/AgentAlert.swift:44-63`,
`SOM/Views/HomeView.swift:404-410`; [marketing] releases 3.2.5 and 3.2.8.

### 6.6 Local inference engine

Gemma 4 E4B (`gemma-4-E4B-it.litertlm`, ~3.66 GB) via the vendored LiteRT-LM v0.13.1, Metal for text
and vision, speculative decoding (2 to 3× faster decode), visual token budget 560, KV 4,096 /
16,384 tokens, max output 1,024 tokens, engine reload every 40 items. [doc] Engine doc `:27-50`. A
larger local frontier model is bring-your-own (LM Studio or a Responses endpoint; Qwen3.8-27B given
as an example). [marketing] `README.md:171-186`. Releases 3.2.5+ say "The optional local model
requires M3 or newer, at least 32 GB RAM, macOS 26.4 or later, and 50 GB free disk space", and 3.2.5
"previews Qwen4-35B-A3B as coming soon". [marketing] GitHub releases 3.2.5 to 3.2.9 (not in the
cloned source, which is at 3.2.4).

### 6.7 Scheduler and WakeHelper

- A root LaunchDaemon that is the same app binary relaunched with `--wake-helper-managed`; it uses
  `pmset -a disablesleep 1` to hold a closed lid awake and `pmset schedule wake` for 3 AM, with a
  deadman timer (the app heartbeats every 60 s) and a 6-hour absolute awake ceiling; it cancels the
  armed wake if the app quits. [doc] `SOM/Scheduling/Documentation - Overnight Scheduler & Wake Helper.md:39-60`.
- Battery limits: 50% to start the initial run, 30% to start an update, 20% reserve; thermal checks.
  [doc] same file `:26`.
- Log at `~/Library/Logs/SentientOS/scheduler.log`. [doc] same file `:29-30`.

### 6.8 Provider choice

ChatGPT subscription (default, via the Codex CLI), Claude subscription (Claude Code `claude -p` plus
the subscription bridge), OpenRouter (Kimi K3 pre-entered), LM Studio, a custom Responses endpoint,
and **Sentient hosted** (Sentient-funded Anthropic inference through a metered Cloudflare gateway
with Supabase accounting; "Up to 60 active Sidekick minutes a day"). Custom endpoints must pass a
vision probe (read back a random 4-digit code from a PNG). A loopback `ResponsesTranslator` adapts
Codex's tool dialect for naive servers. [doc] BYOM doc; [code] `SOM/Cloud/ModelBackend.swift:32-35`;
`HostedInference/README.md`.

### 6.9 Teams, pricing, invitations

- "Our next 1,000 users keep Sentient free for life"; "For a limited time, our first teams get all
  of Sentient for free"; the business model is enterprise integrations, commercial licensing (AGPL
  dual license) and support. [marketing] `README.md:19`, `:115`, `:208`; `LICENSING.md`.
- Invitation program with codes (`FINAL_1000`, `WAITLIST_OGs`), lifetime-access receipts in Supabase,
  a celebration animation and a "You've been upgraded." notification. [doc] Onboarding doc `:32-39`;
  [code] `SOM/System/Notify.swift:58-60`, `SOM/Invitations/*`.
- No in-app payment; ChatGPT Free/Go users get an "Upgrade to Plus" offer only on a real provider
  limit. [doc] Sidekick General `:144-154`.

### 6.10 Privacy, telemetry, updates

- Privacy story: on-device first pass; the chosen model sees summaries, knowledge and screenshots;
  quick actions and voice use separate cloud relays; MCP sharing is opt-in and encrypted.
  [marketing] `README.md:135-169`; `SECURITY.md`.
- Marketing vs code nuance: the MCP consent asset says "our relay stores unreadable ciphertext. We
  could not read it if we wanted to." (`readme-mcp-sharing.png`), while the engineering doc says the
  relay "decrypts in memory to serve authorized requests" and "does not claim the running service
  cannot access plaintext while serving a request". [doc] MCP Mirror doc `:8-11`.
- Telemetry: Sentry (crashes, hangs) and TelemetryDeck (usage), both on by default in Release;
  "Share crash reports" and "Share extended usage analytics" toggles; a core tier plus AI-written,
  format-validated Sidekick workflow phrases stay on even with extended analytics off. [doc]
  Diagnostics doc `:1-26`.
- Updates: Sparkle 2, checks every 3 h, silent download and a windowless Chrome-style relaunch when
  idle, mandatory (no skip); notification "Sentient just updated." / "Now running version …" and a
  green capsule with a changelog link. [doc] Updates doc; [code] `SOM/Updates/UpdateNotice.swift:69`.

### 6.11 Notifications, empty states, errors, permission prompts

- Notifications (all through `Notify.now`): "Sentient just updated.", "You've been upgraded." /
  "Sentient is yours for life. Open Sentient to see your gift.", "Connector needs attention", and
  Agent Watch alerts. Permission is requested only on an explicit Allow. [code]
  `SOM/System/Notify.swift`, `SOM/Agents/AgentRegistry.swift:18`, `SOM/Updates/UpdateNotice.swift:69`.
- Home banner slot (one capsule, most severe first): red live `HealthCaution`, amber morning-after
  `OvernightCaution`, green just-updated. [doc] Views doc `:218-221`.
- Empty states: Knowledge "No knowledge base yet"; sky "Your sky is still forming."; Analysis "No
  vault yet · your first analysis builds it"; Agents "No agents running.". [code] as cited above.
- Processing error copy, for example "Codex isn't logged in", "We hit ChatGPT's usage limit", "No
  internet connection", "This batch was too big to send", "Your Mac's disk is full", "Processing got
  stuck" with "The work stopped making progress, so I ended it. Everything so far is saved; hit
  Retry and I'll pick up right where we stopped." [code] `SOM/Views/ProcessingView.swift`.
- Permission prompts: Full Disk Access (per protected source, with the drag guide and a guarded
  relaunch), Screen Recording and Accessibility (computer use, Magic Reply, quick actions),
  Automation (native helper), Calendar Full Access (EventKit), Microphone (voice), Notifications,
  and Login Items / background item (wake helper). [doc] System doc, Permission Gate doc, Settings
  doc `:179-194`, `:247-249`.

---

## 7. Design system cues

- **Design bar**: "OLED black as a material; the app speaks SF (`.display()`), the user's life
  speaks upright serif (card titles, note names, the letter), the machine whispers mono caps; the AI
  gradient glow is jewelry (one or two glowing objects per screen); motion is physics; no em dashes,
  no serif italic display, no borrowed brand hues." [doc] Views doc `:10-14`.
- **Tokens file**: `SOM/Views/Theme.swift` (hand-written, no generator). `bg` black, `panel`
  rgb(0.053, 0.058, 0.072), `elevated` white 5%, `stroke` white 9%, `secondary` white 55%, `accent`
  soft violet (0.62, 0.55, 1.0), `knowledgeAccent` #8ea6ff, `knowledgeLink` #6fb6ff, `dawnCyan`
  (0.333, 0.757, 0.941); `Ink`: `cardBG` #0c0c0f, `statusInk` #e9e7ee, `body` #9b9aa0, `label`
  #6e6d75, `deepMuted` #56555e, `bright` #cfcdd6, `green` #4ade80, `amber` #ffc371, `gold` #d9b34b,
  `red` (1.0, 0.36, 0.36), `chipInk` #8a8990, `chipBorder` #1d1d22. [code] `Theme.swift:14-78`.
- **AI gradient** `GlowHalo.stops` (shared by the notch, progress bar and website): #fde2a3 →
  #ff8e3c → #ff4646 → #e8388f → #9b48d4 → #6c5ce5 → #4a90e2 → wrap. [code]
  `SOM/Views/GlowButton.swift:89-99`. A second `magicGlow` teal→purple ramp is in `Theme.swift:38-46`.
- **Type**: SF system for chrome; bundled **Instrument Serif** (OFL) plus `design: .serif` (26 uses)
  for note names, card titles and letters; monospaced caps with wide tracking (`MonoCaps`) for
  labels and HUD. [code] `SOM/Media/Fonts/InstrumentSerif-Regular.ttf`, `Theme.swift:88-100`.
- **Materials**: always-active AppKit blur with a fixed dark tint on expanded notch surfaces; native
  Liquid Glass on compact external activity; `glassCard`; grain and slow blurred colour shapes on
  Home at 18 Hz. [doc] Notch visual `:64-68`; Views doc `:152-155`.
- **Brand mark**: `Orb` (a glassy planet with a 3D ring) and `WebsiteLogoMark` (gradient disc,
  blur at 24% of diameter, white centre dot); the menu-bar icon is a monochrome template. [doc]
  Views doc `:346`; Notch visual `:90-97`.
- **Motion**: springs, "stars glide, never boing"; Reduce Motion and Low Power always respected; no
  per-frame blur or `@Published` writes. [doc] Knowledge doc `:49`, `:97-98`; Notch visual lessons.
- **Haptics**: trackpad `.alignment` tick on notch hover. [code] `NotchWindowController.swift:752`,
  `CommandCoordinator.swift:916`. **Sounds**: none found (no `NSSound` / `AudioServicesPlay` calls;
  an observed absence).
- **Copy tone**: lowercase, friendly founder voice in the README and release notes ("hey everyone!
  sentient 2.7 is here :D", "A rather useful place to keep one :v", "...an entire afternoon's
  ambition :c", signed "-- Jesai & Aditya"); in-app copy is sentence case, short, sometimes first
  person from the app ("I'll pick up right where we stopped."), with no em dashes by rule.
  [marketing] `README.md:33`, `:68`, release 2.7; [doc] Settings doc `:238-241`.
- Connector brand marks live in `SOM/Assets.xcassets/*Mark.imageset` (Apple Calendar, Apple Mail,
  Apple Notes, GitHub, Gmail, Google Calendar, Google Drive, Granola, iMessage, Notion, Outlook,
  SiYuan, Slack, WhatsApp).

---

## 8. Repository and release signal

- Repo: 857 stars, 98 forks, 7 watchers, 97 open issues+PRs, created 2026-06-10, last push
  2026-12-11; topics include `knowledge-base`, `second-brain`, `local-first`, `mcp`. Description:
  "An on-device LLM understands your entire life, then proactively offers to get your work done
  through computer use." (`gh api repos/Sentient-OS-Labs/sentient-os`, read 2026-12-21)
- **Release cadence**: 1.0 on 2026-07-19, then 1.1 to 1.3 within a week; 1.4 to 1.7 in
  September and October; 2.0 on 2026-10-11 (Double Tap, Claude support, Outlook / Slack / Granola /
  Apple Mail / Calendar sources); 2.5 (one continuous Sidekick chat); 2.7 (rotating starters, model
  tiers); 2.8 (Summarize ⌘, / Proofread ⌘. / voice); 3.0 to 3.2 (physical notch tap, 2026-11-12 to
  11-15); 3.2.5 (Agent Watch); up to 3.2.9 on 2026-12-11. About 34 macOS releases in five months,
  often several a week. Separate **Windows** releases exist (`windows-2.7.0` "unsigned preview" on
  2026-10-28 through `windows-v3.1.10` on 2026-11-23, with `SentientOS.App-win-Setup.exe`), although
  the README still says "Windows isn't available yet". (`gh api .../releases`)
- **Source lags binaries**: the default branch receives "Publish ... source update" squashes; the
  newest commit bumps to 3.2.4 while binaries are at 3.2.9. The last ~45 commits are mostly
  "Publish Sentient OS X source update", plus the SiYuan source, diagnostic exports and configurable
  shortcuts, invitation gifts, Sidekick memory, Agent Watch and Notion. (`gh api .../commits`)
- **Issues (96 total, 75 open)**, top themes by reactions then comments:
  1. Permission detection and computer-use reliability (Accessibility / Screen Recording "Not
     checked" while granted #378, #261, #286; Codex install/runtime errors #343, #268).
  2. Shortcut conflicts: "Please consider reverting the Command , keyboard shortcut" (#391, most
     reactions), notch conflicts with other notch apps plus custom providers (#242), remapping (#282).
  3. Connector and source failures (Gmail verification #377, Notion property-only pages #376, "Some
     of the sources keep failing" #361, one failed Apple Calendar event blocking the whole window).
  4. Provider choice: Chat Completions-only APIs, Gemini keys, Z.AI, nano-gpt, OrcaRouter, proposals
     for a larger local model (Bonsai-27B).
  5. Plan and billing confusion around ChatGPT Plus detection (#246, #272) and Codex quota burn.
  6. Feature requests: Telegram, Discord and Google Chat sources; i18n (German, Russian, Chinese);
     drag-and-drop files and image paste into Sidekick; an activity log of computer-use actions;
     dismissing a recommendation without executing it (#302); Linux; multiple Google accounts.
  (`gh api .../issues?state=all`)

---

## 9. Asset files

35 files, about 35 MB. Only the ones shown in [the main note](SENTIENT_OS_RESEARCH.md) are in `assets/repo/`. README assets come from
`.github/readme/`; app assets from `SOM/Assets.xcassets/` and `SOM/Media/`. Several README images
show the founder's own (public) knowledge base; treat them as marketing material.

| File | Caption |
|---|---|
| `readme-hero-banner.jpg` | README hero banner: "hand off the work you're already doing", notch, cursor, YC badge. |
| `readme-knowledge-folder-and-constellation.jpg` | Marketing mock of the Knowledge window: sidebar domain folders, a README "Personal Knowledge Vault" overview, a mini constellation, "Saved locally on your Mac". |
| `readme-constellation-view.gif` | Screen recording of the real Knowledge window switching between the Constellation View and the Reader View on an 88-note vault. |
| `readme-constellation-view-frame-1..5.png` | Key frames: the sky with a hover card (domain kicker, serif note title, preview), HUD "88 NOTES · 189 THREADS · 8 CONSTELLATIONS", "Your life, from above.", then the Reader View with sidebar domains, the Overview README portrait, Edit and Reveal in Finder. |
| `readme-magic-reply-double-tap.gif` | Three Magic Reply recordings (Gmail, Slack, iMessage); drafts stay unsent. |
| `readme-magic-reply-double-tap-frame-1..6.png` | Key frames across the three apps: caret swirl and the pasted draft. |
| `readme-sidekick-notch-task.gif` | Sidekick in the notch: "handle this" on a Gmail thread; it drafts a reply with availability and attaches a proposal. |
| `readme-sidekick-notch-task-frame-1..6.png` | Key frames: notch prompt with the gradient glow, work progress, finished email. |
| `readme-morning-home.jpg` | Home with six proactive cards (overdue Gmail reply, Canva renewal, train booking, expenses, Hawaii group plan) and the gift envelope "For You"; an older layout with "I'VE READ 851 THINGS SO FAR" and a "Tell me what you want me to DO" composer. |
| `readme-proactive-morning-cards.jpg` | README "example morning cards" image. |
| `readme-overnight-on-device-scene.png` | Onboarding-film still: files and screenshots flowing into a Mac for on-device analysis. |
| `readme-under-the-hood-engine.png` | Architecture card: Your Mac (sources → Gemma 4 E4B "runs 90% of Sentient's compute" → knowledge base → morning cards / Sidekick), Your ChatGPT plan, and Sentient's servers "There's nothing here." (older; names gpt-5.6 sol). |
| `readme-mcp-sharing.png` | Cloud MCP consent card: "Give your AIs your knowledge base.", AES-256-GCM claims, a sample "what do you know about me?" chat, and the Markdown tree AIs see. |
| `connect-ais-chatgpt-step-1..3-frame.png` | Frames from the bundled tutorial clips for connecting the MCP to ChatGPT. |
| `connect-ais-claude-step-1..2-frame.png` | Frames from the Claude connection tutorial clips. |
| `app-icon-512.png` | App icon, 512 px. |
| `sentient-logo.png` | Sentient logo image asset. |
| `notch-calibration-luma-reference.png` | `NotchCalibrationLuma` asset: a phone screenshot of a glowing four-point sparkle on black, used as a luminance reference in notch calibration. |

---

## 10. Gaps and caveats

- Nothing was built or run, so rendered UI is described from code strings, docs and README assets,
  not a live app. Panes whose views I did not open line by line (for example `ConnectAIsView` copy)
  are summarized from the docs.
- The cloned source is at 3.2.4 while binaries are at 3.2.9; features named only in the 3.2.5 to
  3.2.9 release notes (page-aware Magic Reply, Take Over → Agent Watch handoff, an optional built-in
  larger local model) are marketing-only here. Agent Watch itself is in the code.
- The MCP mirror server is a separate repo (`Sentient-OS-Labs/sentient-os-mcp`) that was not
  cloned; its behavior comes from the app-side doc.
- The website and Instagram were out of scope for this pass (a separate child covers them).
- Docs reference a design-inspiration folder (`Our_Stuff/Claude_Context/UI_Inspiration/`) that is
  not in the public repo.
