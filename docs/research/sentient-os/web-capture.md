# Sentient OS: web capture for the design and feature research doc

Captured 2026-12-21, about 17:10–17:50 UTC, from a signed-out session on Windows 11. Tools: `curl`, headless Chrome driven by Playwright (`playwright-core@1.63.0`, system Chrome channel, fresh context per run, no cookies or logins), the T3 preview browser in its incognito profile (two tabs, both closed), and `ffmpeg 9.0.1` for video frames.

Assets: 212 PNG files (about 53 MB) were captured and are indexed at the end of this file. Only the ones shown in [the main note](SENTIENT_OS_RESEARCH.md) are in the repository; a file name without a link was not added. Verbatim page text is saved under `source-text/`, which holds the homepage, `/privacy-core`, `/privacy`, `/team` and the YC launch post. Raw demo videos (about 25 MB) were kept outside the repository.

Each section separates **Observed** (what was seen or measured) from **Claimed** (what the company or a third party says). Claims are not verified.

## Headline findings

1. **@rishi16x is not connected to Sentient OS.** The bio reads "building @commonplace.so / serif fonts and a lot of beige." All eight posts in the signed-out grid promote Commonplace. None of the eight captions, nor the first 2,500 characters of each post page (comments included), contain the word "Sentient." The Sentient OS founders are **Jesai Tarun** (Founder/CEO, GitHub `theJayTea`) and **Aditya Vellanki** (Founder/CTO, GitHub `AdityaHemanthVellanki`, YouTube `@adityahvellanki`, X `x.com/aditya_vellanki`). The source is the YC company page.
2. The product is a **free, open-source Mac app** (AGPL-3.0, Swift, 857 GitHub stars). It runs an on-device model overnight over local sources and writes a **plain-Markdown knowledge folder**. Three features sit on top of that folder: **Sidekick** (computer use with its own cursor, started from the notch), **Double Tap** (double-press right ⌘ to draft a reply) and **Proactive intelligence** (morning suggestion cards). A Windows alpha is available by invitation only.
3. Design language: a pure black (`#000`) canvas with white type, iridescent "orb" and glow accents, and a scroll-scrubbed 3D storytelling sequence (GSAP ScrollTrigger, Lenis smooth scroll and a three.js / react-three-fiber orb). The type stack is **Satoshi** (body), **Cabinet Grotesk** (display), **Digital Numbers** (clock) and **IBM Plex Mono** (eyebrows and labels). The page uses product-mock UI instead of photography.
4. Community: three r/macapps launch posts (2 May, 20 July and 12 October 2026); Reddit itself blocked every signed-out read. There is one Show HN (2 May 2026, 3 points). No Product Hunt listing for this product was found, and Product Hunt returned 403. Third-party YouTube coverage is small explainers and an AIM Network interview.

---

## A. Website: https://sentient-os.ai

`robots.txt` allows everything. `sitemap.xml` lists only `/`, `/privacy`, `/privacy-core` and `/team`. The site is built with Next.js (Turbopack chunks) and hosted on Vercel, with Vercel Analytics and Speed Insights.

### A.1 Navigation and global chrome

**Observed.**
- **Nav:** logo "Sentient OS" with a small ring-orb glyph on the left; a centred dark translucent **pill** holding three links: 🔒 "Privacy at the Core" → `/privacy-core`, "Use Cases" → `/`, "For Teams" → `/team`; GitHub icon on the right. After scrolling, a white **"Download for macOS"** pill with a warm halo glow joins the right side. On mobile the bar shows "🔒 Privacy", GitHub and a hamburger ("Open menu").
- **`/download` is a redirect, not a page.** `HTTP 307 → https://github.com/Sentient-OS-Labs/sentient-os/releases/download/3.2.9/SentientOS-3.2.9.dmg` (`X-Robots-Tag: noindex`). See the tool errors section: the first `curl -L` followed this redirect by accident.
- **Footer:** "Sentient OS / Your Mac, a little more sentient." with Download for macOS, Try the Windows alpha and the copyable command `brew install --cask sentient-os-labs/tap/sentient-os`. Links: Home, Privacy at the Core, Use Cases, For Teams, Contact (`mailto:feedback@sentient-os.ai`), Our GitHub; "© 2026 Sentient OS, Inc. | Privacy Policy". Footer link labels are split into per-letter spans, which suggests a letter-roll hover animation. The span structure was observed; the motion itself was not recorded.

### A.2 Homepage, section by section (1440 × 900 desktop)

| # | Section | Verbatim copy (key lines) | Interaction and motion observed | Images |
|---|---|---|---|---|
| 1 | Hero | "Backed by [Y] Combinator" / **"Hand off the work you're already doing."** / "On-device AI that understands your entire life overnight." / "Sentient picks up tasks on your computer with its own cursor. And drafts replies in your voice in two taps." / buttons "Download for macOS", "Try the Windows alpha", link "Install with Homebrew ⌄", "Scroll to know more" | Animated iridescent particle orb (red, orange, violet, cyan dot-mesh) inside a thin grey ring, with soft coloured corner glows. The Download button has a white halo glow. The Homebrew link opens an inline command box with a copy button. The Windows button opens a modal. Headline lines are `aria-hidden` spans, which points to a line-reveal animation. | site-01 … 05 |
| 2 | Feature cards | **Sidekick** "Hand off a task": "Just click your notch to let Sentient take over your work with its own mouse cursor. It already knows what's going on in your life." **Double Tap** "Draft the right reply": "Double tap your right ⌘ key and Sentient writes what you'd have written, because it knows your life. Don't waste your morning replying to 15 emails." | Two large rounded dark cards. Each has an app-style header (icon tile, title, subtitle) with a yellow progress bar under it that tracks video playback. Autoplaying muted MP4 demos. The Double Tap card scales up as it scrolls into view. | site-06, 07 |
| 3 | Social proof | "15,000+ Mac users. And counting." / "r/ Top post of the month · r/macapps · launch reception" / quote cards: "Just gave it an award, best app concept in a while" (u/Ok-Rest-5321); "Been kicking the tires around with this today and loving it." (u/BinaryLiturgy); "love love love this … this seems like a simple setup" (u/broad101); "finally an app that looks like some effort has been put into building this" (u/Soft_Yesterday5746); "Wait this is incredible!" (u/AceReviewer) | **Odometer counter**: each digit is a vertical 0–9 strip that rolls into place. Quote cards and company logos scroll in an infinite **marquee** (the list is duplicated in the DOM). Logos, from file names: Actioneer, Adobe, Andela, AnywhereWorks, Aputure, Bizzabo, Brevo, Cisco, ConnexAI, Deloitte, Docusign, Evoila, Gnrgy, inFlow, InPost, Instawork, Lenskart, Liquid AI, Mamikos, Nebius, Nielsen, noon, Pronto, PushOwl, Stanford, Teamleader, Truss, UC Berkeley, Valley AI, XALT. A black band with diagonal stripes (`/breaker/diagonal-stripes.svg`) separates sections. | site-08 |
| 4 | Overnight | Clock "**03:00 AM**" / **"It did the catching up while you slept."** / chips Notes, Emails, Messages, MON 10 Calendar, Files, Screenshots / "Sentient's on-device model reads your local sources." / "Your knowledge comes together overnight, ready to help with the day ahead." | A section about 4,650 px tall, **pinned and scroll-scrubbed**. The green seven-segment clock uses the Digital Numbers font, with "z z Z" sleep glyphs and digit columns rolling to 03:00. Source chips float over a **3D wireframe funnel grid**. Real app icons (Slack, Calendar, Messages, Photos) fall into the funnel throat, which opens into a circular portal and then morphs into the orb. Copy fades in to the left and right of the orb. | site-09 … 15 |
| 5 | Knowledge preview | "Knowledge EXAMPLE · On your Mac / YOUR KNOWLEDGE" / file tree README.md, Company, Work, Projects, People, Plans & travel, Technology & research › Apple silicon.md, Mac setup.md, Preferences › Interface taste.md, writingstyle.md / "Plain Markdown. Entirely yours." / "CONNECTED NOTES" / "Ideas stay connected. Follow a link to explore." / "5 example files · Plain Markdown · Personal details omitted" | A **working mini-app**: a macOS window mock with a sidebar tree, a reading pane and a connected-notes rail. Clicking a file swaps the document. Inline wiki-style links (e.g. "Apple Silicon and Local AI") are clickable. The document text is in prose, in the third person ("They care about…"). Full text of README, Interface taste.md and writingstyle.md is in `source-text/home-text.txt` and in the extract below. | site-16 … 19 |
| 6 | Three ways | **"One understanding / Three ways to get on with life."** / "When you ask. Sidekick" / "In two taps. Double Tap" / "Before you ask. Proactive intelligence" | Three small illustrated mocks: a notch prompt "finish this for me" with a yellow cursor, a ⌘ "command" keycap with a blue tooltip, and a glowing "Overdue · Gmail · You ghosted Carl." card. They become a **sticky tab bar** with an underline indicator for the use-case section. | site-20, 21 |
| 7 | Use cases | "01 · SIDEKICK / "Finish this for me" / Sidekick uses your computer like you do with its own cursor. And it knows everything going on in your life to take over instantly." List: 01 Finish applications, 02 Fill out forms, 03 Unsubscribe from junk email, 04 Order items, 05 Book flights / "02 · DOUBLE TAP / Exactly what you'd have written. In two taps. / Double Tap ⌘ draws from your entire personal context to write the reply you would have written. In 2 seconds." List: 01 Reply to queries, 02 Reply to coworkers, 03 Don't ghost people / "03 · PROACTIVE INTELLIGENCE / A head start. Before you even ask. / Wake up to useful work noticed, researched, and prepared. Review it, then decide what happens next." | Numbered list items switch the demo video. The active item gets an orange-red number and a left bar. A "Play demo / Pause demo" chip sits on the player. Proactive cards form a **stacked deck that auto-advances** (Carl → Canva Pro → Amtrak → Denver expenses → Hawaii group trip). Each card has a mono eyebrow (e.g. "OVERDUE · 3 DAYS · GMAIL", "RENEWS TOMORROW · $119 · COMPUTER USE"), a headline, body text, a primary pill and a "read the draft/plan/message" link. | site-21 … 28 |
| 8 | Privacy | **"Personal AI. Privacy at its core."** / "Sentient understands your local sources on your Mac. You choose the AI that puts that understanding to work, and the knowledge it builds belongs to you." / cards "On-device understanding." "Your choice of AI." "Knowledge you own." / "See how we protect your privacy →" / "Open-source app and infrastructure. See how it works ↗" | Glowing circuit-board **chip render** (`/security/chip.webp`) behind the headline. Cards with icon tiles. | site-29 |
| 9 | Teams breaker | **"The work between the work adds up."** / "Customer follow-ups. Project updates. Forms, meetings, loose ends. Give your startup a little more room to do its actual work." / "Sentient for Teams" | Full-height section with a radial burst of purple light rays behind a small dark card. | site-30 |
| 10 | FAQ | **"Before you make it yours."** / "Privacy, control, and getting started." / "Privacy at the core →" / two columns "Privacy & control", "Using Sentient" (11 questions) | Accordion with + icons. The full answers are in the extracted text. | site-31, 32 |
| 11 | Lifetime offer and footer | **"Use FINAL_1000 in-app. Keep Sentient free for life."** / "Enterprise will pay for support and connectors" | A dot-matrix halftone field fades up into the footer. | site-33, 34 |

**Windows alpha modal (observed, not submitted).** The modal reads "Join the Windows alpha invite list / Leave your email and we'll let you know when your spot opens. / Email [you@example.com] / Request an invite / Windows alpha updates only. Privacy policy". The form has `email` and hidden `website` inputs; the hidden field is probably a honeypot. The modal sits over a blurred page and has a rainbow-gradient border glow. (site-04)

**Mobile pass (390 px, iPhone UA, 2×).** The layout is a single column. The hero CTA changes to "Download on your Mac" with a share icon, and "Try the Windows alpha" stacks under it. The feature cards become full-width with demo videos playing inline. The counter and logo marquee stay. The overnight funnel sequence still plays, in vertical framing. The use-case tabs stay sticky but become compact text tabs. The proactive deck shrinks to a single card. FAQ questions wrap into larger touch rows. The footer shows a full-width brew command box with a copy icon. (site-m00 … m18)

### A.3 Homepage FAQ: verbatim answers that matter for features

- **How is Sentient free?** "Sentient runs most of its AI on your own Mac, which keeps our costs low. Our business model is enterprise: companies pay for work integrations and support, while you get a free, open-source personal assistant. Your data isn't how we make money…"
- **Does Sentient record everything I do?** "No. Sentient doesn't continuously record your screen. It learns from the sources you enable, like your notes, messages, and files. When you ask Sidekick to do something or use Double Tap, Sentient can capture screenshots to understand what's on screen…"
- **Can I see, change, or delete what it knows?** "All of it. Open Sentient's Knowledge window to read, correct, or remove what it has learned about you. Underneath, it's ordinary text files in a folder on your Mac…"
- **Will it send messages or do things without asking me?** "Sentient can prepare suggestions overnight, but it waits for your approval before acting on them. Double Tap writes a draft for you to review and send…"
- **Why does Sentient need Full Disk Access?** "macOS protects the local databases used by apps like Apple Notes, Messages, and WhatsApp. Full Disk Access lets Sentient read those sources on your Mac…"
- **When does Sentient do daily processing?** "Every night at 3 AM, as long as Sentient is open in your menu bar and your Mac is plugged in… Your Mac can be asleep with its lid closed: Sentient wakes it quietly for the run, then lets it go back to sleep."
- **What devices does it run on?** "An Apple silicon Mac, M1 or newer, running macOS 15.4 or later. The built-in on-device model works with 8 GB of RAM… Windows is in alpha. Join the invite list to request access."

### A.4 Knowledge preview sample text (verbatim excerpts)

- README.md, "Personal knowledge": "Their interests connect Apple hardware, local AI, cognitive science, philosophy, and product design… **How they evaluate software** They care about visual hierarchy, interaction speed, and whether an interface makes its behavior understandable… Hidden system state is a particular source of frustration: polish includes being able to tell what a tool is doing."
- Interface taste.md, "Product Design and Interface Taste": "**Clarity before decoration** A futuristic appearance is not enough on its own… **Visible system state** They dislike software that hides what it is doing…"
- writingstyle.md, "Writing preferences": "**Match the depth to the question**… **Tone and expression** A warm, conversational tone fits better than stiff formality… For emails, they prefer avoiding em dashes."

These excerpts show the shape of the output format. Each note is long-form third-person prose with H2 subheads, inline wiki-links, a "CONNECTED NOTES" list and a folder taxonomy (Company / Work / Projects / People / Plans & travel / Technology & research / Preferences).

### A.5 /privacy-core ("Privacy at the Core")

**Observed copy.** **"Personal AI. Privacy at its core."** / "Sentient uses on-device inference to understand your world, keeps your knowledge on your Mac, and lets you choose the AI that puts it to work." The hero has an anchor chip row: On-device understanding / Your choice of AI / Knowledge you own.

The data-flow diagram reads left to right: "Your Mac · 3:00 AM" → sources Apple Notes, Messages, Apple Mail, Apple Calendar, Screenshots, Files → "Sentient's on-device model / Reads your selected sources on your Mac." → "Privacy-filtered summaries" → "YOUR CHOICE: Your frontier model · ChatGPT or Claude · Your subscription / Your own strong local model · Runs on your Mac / OpenRouter · Your choice of model". Below it: "ChatGPT and Claude plans also offer 100+ connectors through their directories."

The remaining sections:
- "What it knows about you. Yours to open. Yours to edit." with the same Knowledge window, and "Optional, encrypted sharing with the AIs you choose".
- "You choose what puts your knowledge to work.", with a **segmented toggle** "Local model / Your cloud provider" that swaps the diagram. The diagram reads "Your task context: Relevant knowledge, your request, and screen or app context" → "A larger local model: LM Studio · Ollama".
- "ZERO DATA RETENTION / Fast replies. Privacy built in."
- "Open source / See how we built it." with two link cards ("sentient-os · Explore the app", "Sentient OS Labs · Explore the infrastructure").
- FAQ: "Your controls, explained."

**Claimed.** "For low-latency replies, the Double Tap drafts we cover use the OpenAI API with Zero Data Retention. We cover the cost for our first users. With this route, a screenshot, your knowledge including the one-time writing snapshot, and your instructions use GPT 6.1 Sol through the OpenAI API… As a YC company, we've worked with OpenAI to enable Zero Data Retention for our users, so it's ridiculously private." Also: "Crash reports and extended analytics are enabled by default; you can turn either off in Settings → System. Basic usage counts remain enabled."

Images: site-40 … 46.

### A.6 /privacy (Privacy Policy, "Updated November 2, 2026")

The page is long-form text with a "← BACK HOME" link (site-50, 51). Feature-relevant facts, all **claimed**:
- macOS sources: "files, saved screenshots, Apple Notes, iMessage, WhatsApp, Apple Mail, and Apple Calendar".
- Windows sources: "selected files, Sticky Notes, selected Phone Link conversations or supported local iPhone backups, and classic Outlook mail and calendar".
- "Native computer use on Windows uses a private local runtime prepared from the ChatGPT app installed on your PC and a compatible signed-in Codex CLI."
- Double Tap passes "a screenshot of the display under your pointer, your knowledge base including selected one-time writing-style examples, and your instructions… through Sentient's Cloudflare-hosted relay".
- The writing snapshot "lives in writingstyle.md inside your knowledge base. Open Settings → Double Tap → Show writing examples".
- Optional MCP sharing: "Sentient encrypts a copy of the knowledge folder on your device with AES-256-GCM before upload. Our open-source, Render-hosted relay stores encrypted knowledge without persisting the decryption key."

The README adds separate cloud routes. "⌘," summarizes and "⌘." proofreads through OpenAI, YouTube transcripts come through Supadata, and dictation goes to ElevenLabs Scribe.

### A.7 /team ("For Teams")

The nav label is "For Teams". The page has no founder or team bios.

**Observed.** **"Your team has better things to do."** / "Get through replies, hand off repetitive tasks, and catch the follow-ups that slip. Sentient brings your context into the apps you already use." / "Download for macOS" + "Talk to the founders" (`mailto:feedback@sentient-os.ai?subject=Sentient%20for%20our%20team`). The anchor chips are "Clear the morning pile · Hand off the busywork · Catch the loose ends". The page has three **interactive illustrated demos**:
1. **Double Tap**, "15 unreads each morning. Get back your time." Selectable prompts ("Any update on the rollout?", "Where did we land on this?"…) feed a conversation pane. A "Project notes" context chip, labelled "First group live. Final QA pass pending.", produces a "Double Tap · Unsent draft". Caption: "Review it. Make it yours. Send." with a ⌘ ⌘ keycap pair.
2. **Sidekick**, "Finish this for me." Tabs: File my expenses / Update the CRM / Finish this form. A fake menu bar ("Sentient OS File Edit View 10:24 AM") sits above a notch prompt "Sidekick · What can I take over? ↵" and a mock expenses web app. A "Watch it work" button plays the run (the click failed in automation; see the errors section). Caption: "Illustrative demo".
3. **Proactive**, "Ready before you ask." A "Good morning. Here's what I can take off your plate." dashboard with a top bar "Analysis · Knowledge · Give AIs Knowledge" and five cards. Clicking "Should I send it?" changes the card to "Follow-up sent". "read the plan" opens a plan sheet titled "Plan · Computer use / Before the trial renews". The dashboard has a "Reset demo" button and a computer-use input labelled "Tell me what you want me to DO".

Closing copy: "For a limited time, our first teams get all of Sentient for free." Images: site-60 … 68.

### A.8 Demo videos (public MP4s, frames via ffmpeg)

Source config found in JS chunk `SIDEKICK_DEMOS` / `DOUBLE_TAP_DEMOS`. Sidekick clips ship as AV1 with an H.264 fallback; the H.264 files were downloaded.

| Video | Size, length | What the frames show (observed) |
|---|---|---|
| `/demos/sidekick/job-application-demo-h264.mp4` | 1080², 7.8 s | Black **notch pill** at top centre with a rainbow-gradient rim. The user types "finish this f…" and the pill expands into a status ticker ("Remembering Career and Recu…k and Projects/", `mcp: sentient_native/get_app_state (comple…`). The cursor fills a "Pied Piper / Software Engineer" application, opens a Finder file picker for "Aditya Resume" and fills First name "Aditya". |
| `…/tax-filing-demo-h264.mp4` | 1112×1080, 8.3 s | Typing "f…" in the notch, then a motion-blur zoom transition, then "clearfile" tax-return form fields filled one by one (John / Smith / Married filing separately / San Francisco); a state dropdown opens. |
| `…/junk-email-unsubscribing-h264.mp4` | 1080², 8.6 s | "unsubscribe from all junk email" typed in the notch, the ticker shows "Reading Gmail", then a Gmail inbox and a Southwest preferences page with unsubscribe checkboxes. |
| `…/amazon-demo-h264.mp4` | 1080², 8.1 s | An iMessage from "Aditya" reading "Can you order items for it?", then "or…" typed in the notch, then Amazon Whole Foods rigatoni results, then "1 in cart". |
| `…/book-flight-demo-h264.mp4` | 1080², 8.6 s | "book" typed, ticker "I'll check your Google Calendar, read the…", then Google Flights Boston → San Francisco, then a Delta page. |
| `/demos/doubletap/email-db1.mp4` | 1278×1080, 5.0 s | Gmail "Pre-Interview Check". A glowing ⌘ "command" keycap pops up, a circular shimmer loader sits in the reply box, then the drafted reply appears ("Absolutely! At my previous job, I led our checkout redesign…"). |
| `…/slackdb-new.mp4` | 1338×1080, 6.1 s | Slack #project-updates, Ben: "Hey, are we still on track to launch Friday? Anything blocking us?". Keycap, loader, then the draft "Yep, new pages are done and the mobile fixes are in…". |
| `…/imsgdb-new.mp4` | 1242×1080, 5.6 s | iMessage "wait what's the plan for this weekend again? where are we staying?". Keycap, loader, then "cabin in big bear! booked pine ridge, check-in's at 4 on friday. it's got a hot tub lol". |
| `/hero/mobile-orb.mp4` | 360², 8 s | The orb loop used in the mobile hero. |

Frames: `video-*.png` in `assets/site/` (5 per Sidekick clip, 4 per Double Tap clip).

### A.9 Design cues

**Typography (from CSS and font files).**

| Font | Role |
|---|---|
| **Satoshi Variable** | Default sans (`--default-font-family: var(--font-satoshi)`) |
| **Cabinet Grotesk Medium** | Display headlines (17 rules) |
| **Digital Numbers** | The 03:00 AM clock |
| **IBM Plex Mono** | Eyebrows, card meta, brew command |
| Inter, Geist, Arimo | UI mocks inside the page |
| **Instrument Serif** (`--font-team-serif`) | The /team page |

Headlines are large with tight tracking, set in sentence case, and usually two lines with a full stop ("Hand off the work / you're already doing."). Eyebrows are small mono caps with "·" separators ("01 · SIDEKICK", "OVERDUE · 3 DAYS · GMAIL").

**Palette (hex counts from CSS, plus screenshots).** Base colours: `--background:#000`, `--foreground:#fff`, panel blacks `#0b0b0e` / `#0c0c0f` / `#171717` / `#20232b`, grey text `#8a8d98`, light `#e6e6e6` / `#f5f5f7` (the Download pill is `#e6e6e6`). Brand accent `--primary:#e26d45` (orange-red: active list numbers and bars). Glow and orb gradient stops: `#ff8e3c`, `#ff4646`, `#9b48d4`, `#4a90e2`, `#e8388f`, `#6c5ce5`, `#bb65ff`, `#fde2a3` (warm halo), `#ffd414` / `#ffe75c` (yellow progress bar and cursor). The clock is `#5cff85` green. Light cream `#fffdf5` / `#f7f3ec` appears only inside mocks.

**Spacing and shape.** Sizes are fluid `vw` units throughout (e.g. `px-[1.2vw]`, `gap-[3vw]`), so the layout scales almost proportionally with window width. Cards use large radii (about 24–32 px at 1440), 1 px hairline borders in white at low alpha, and dark translucent fills. Buttons are fully rounded pills. Section rhythm comes from full-viewport moments (hero, overnight pin, teams breaker) between denser card sections.

**Motion.** The libraries detected in the JS bundles are **GSAP + ScrollTrigger** (pinned scrubbing), **Lenis** (smooth scroll), and **three.js / react-three-fiber** (the orb and the 3D funnel). Other motion observed:
- odometer digit rolls;
- infinite marquees;
- progress bars tied to video playback;
- card decks that auto-advance;
- modals that blur the page behind them;
- a sticky tab bar with a sliding underline;
- easing `cubic-bezier(.22,1,.36,1)` at 0.58 s for size transitions and `cubic-bezier(.4,0,.2,1)` at 0.15 s for press scale (`active:scale-95`).

**Copy tone.** Short, confident and personal, written in the second person, with frequent fragments ("When you ask." "In two taps." "Before you ask."). The copy is playful in places ("You ghosted Carl.", "Don't ghost people", "ridiculously private") and puts reassurance next to each claim (approval before acting, files you can open).

**Iconography.** Real third-party app icons (Notes, Mail, Messages, Calendar, Files, Photos/Screenshots, Slack). Lucide-style line icons sit in small rounded tiles on cards. A ⌘ keycap is the Double Tap mascot. A yellow arrow cursor stands for Sidekick. The notch pill with its rainbow rim is the product's signature surface.

**Social-proof layout.** The big odometer number and a Reddit badge sit on the left. Right of them, a horizontally scrolling row of quote cards: quote, u/handle and r/macapps, each with a small avatar thumbnail. A logo marquee runs below. The "Backed by Y Combinator" chip sits in the hero.

---

## B. Instagram https://www.instagram.com/rishi16x/ and the real founders

### B.1 Relation to Sentient OS

**Observed (17:22 UTC).** The profile loaded signed-out with HTTP 200. A dialog reading "See photos, videos and more from rishi16x / Sign up and never miss a post from rishi16x…" was closed with its Close button. The header showed: "rishi16x ✓ / 2,977 followers / 23 following / building @commonplace.so / serif fonts and a lot of beige. / commonplace.so/get and 1 more / Highlights". `og:description`: "2,978 Followers, 23 Following, 8 Posts". The grid exposed all 8 posts, and scrolling added none.

**Conclusion.** The account belongs to the Commonplace founder (the reels show him introducing himself as "Rishi"). Nothing in it mentions Sentient OS. Earlier Tesseract research (`docs/research/commonplace/`) had already identified the account the same way. Treat the user's "founder account" label as a mix-up: this account is not a Sentient OS source.

### B.2 Reels (all 8 reachable signed-out; blob-URL players, frames via element screenshots after seeking)

No transcript is provided. The players had no text tracks, YouTube-style captions are unavailable here, and no speech-to-text tool was available. The burned-in subtitle words visible in frames are fragments, not a transcript. The comments are public, but the usernames of third-party commenters are left out below.

| # | URL | Posted (UTC) | Length | Caption (verbatim) | Frames show |
|---|---|---|---|---|---|
| 1 | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 04:57 (marked "Edited") | 154.3 s, 720×1280 | "*yesterday\n\nnow if you're wondering what Commonplace is, it's something I built that maintains your life's information for you, the way you would, if you had the time. It's an extremely powerful organization system built around the most frictionless habit: texting yourself. \n\nIt's free to use. Get it for iOS and Android using the Link in my bio." | The founder talks to camera throughout. Subtitle fragments: "And I've kept the fact", "work and my creations to", "call a graveyard space", "lives digitally", "it was that was bugging". No product screens in the 8 sampled frames. A comment says the app could not be found on the Apple App Store. |
| 2 | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-07 20:59 | 111.6 s | "the most frictionless way to organize your life.\n\ncommonplace is a home for all your life's information, and it organizes your life the way you would if you had the time, with an extremely powerful organization system, that you maintain with no more effort than what you spend texting yourself.\n\ntry it today. link in bio.\n\n#commonplace #productivity #productivitytips #secondbrain #organization" | Talking to camera with chat-bubble overlays (the grid thumbnail shows "this is my lunch" → "Logged to your Nutrition: chicken alfredo penne… 1,150 cal…"). Subtitles: "only fulfills", "What if we built an organization", "create a page for them and", "And it's proactive". |
| 3 | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ (collab with rishi16x) | 2026-12-12 19:50 | 78.0 s, 1276×718 | "staying organized, now as easy as texting yourself.\n\nCommonplace is a home for the things you want to keep… Send things as they come to you, and Commonplace builds a library that takes the shape of your life.\n\nOver time, it connects new things with what you've already shared, keeps your pages up to date, and brings things back when they matter again.\n\nLink in bio. Available on iOS and Android…" | A polished launch film on a pale blue sky background. Floating note chips ("lunch $19", "sem_schedule.pdf", "parked on B2, spot 47"); a single "What's on your mind" composer with a mic; a "1,260 kcal" nutrition card with Protein and Carbs bars; a payment list (Maya $30, Ethan $60…); a phone lock screen "Leo turns 10 tomorrow"; a serif title card "✱commonplace / Organization, without the *effort*. / An intelligent home for your life. On iPhone and Android." |
| 4 | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ (collab) | 2026-12-11 09:05 | 63.4 s, 1276×718 | "An intelligent, self-organizing home for your life, built around the most frictionless habit.\n\nCommonplace is a proactive, self-organizing information system, built around the habit of texting yourself… It features an organization engine built from the ground up to be comparable to Notion and other mainstream organization systems, and requires no effort from you to maintain it.\n\nTry it now for free on mobile. Link in bio…" | Serif type ("Every day, you keep track of *life*", "…the information app?"); the composer; an iPhone showing Chat / Home / Library tabs and the bubble "remind you about the dry cleaners at 3:15, before Maya's class."; a Nutrition page; a "Logged $19 for lunch…" reply; a Library list (People 11 people, Lisbon trip, Personal 13 pages, University 6 pages, Tutoring 4 pages). |
| 5 | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-10-29 10:04 | 65.5 s | "notion-level organization, for the effort of texting yourself.\n\nCommonplace is a self-organizing system that takes any information in any form through a single message box, and builds, organizes and maintain the context the way the user would… And it keeps everything interconnected and self-evolving.\n\n#commonplace…" | Screen montage with a talking-head cut-out: home feed ("Statistics lecture", "Plan the gap / Not today"), "My Reminders", "University" week view, Library, "just spent 10 dollars at mcd", "log my nutrition", a voice note. Subtitles: "It brought me my movie ticket", "This is commonplace and it is my", "Commonplace is publicly available on both". |
| 6 | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-10-28 22:49 | 123.7 s | "extremely powerful organization, for zero effort.\n\nCommonplace is a self-organizing system that takes any information in any form through a single message box, and builds, organizes and maintain the context the way YOU would, if you had the time and energy to spend maintaining it.\n\nDownload using the link in my bio.\n\n#commonplace…" | Mostly talking to camera; a "✱commonplace" wordmark overlay; subtitles "is this centuries-old practice", "your". |
| 7 | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-09-10 11:08 | 101.9 s | "one box, for everything in your life.\nit takes anything, and organizes it the way you would, if you had the time.\n\ncommonplace is a self-organizing system built to maintain you life's context in one place. it's purpose built to adapt specifically to your information and needs.\n\nprivate beta access request link in bio.\n\n#commonplace…" | Talking to camera; small note-bubble overlays ("$50.40 on groceries", a long note); subtitles "specifically to adapt", "And that's the problem", "paragraph, a screenshot", "What if I told you that", "amount of effort you put", "change". |
| 8 | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-04-27 18:07 | 104.8 s | "our notes apps don't work. so i built something that does.\n\nwaitlist link in bio.\n\n#productivity #buildinpublic #pkm #notetaking #indiedev" | Talking to camera with a lav mic; icon overlays; subtitles "Hi, I am Rishi and I absolutely suck at remembering things", "So, the next time you want to find something, you don't have to scroll", "But remember is much more than that", "Uh remember is dropping this May and I will be posting a demo this week". |

Images: `assets/instagram/ig-0N-<date>-<slug>-tNNN.Ns.png` (6–8 frames per reel) and the profile `ig-00-…`.

### B.3 Sentient OS founders' public accounts and videos

**Observed sources.**

The YC company page (https://www.ycombinator.com/companies/sentient-os) lists: "Sentient OS (YC F26)", one-liner "The personal agent with zero inference cost.", Fall 2026 batch, founded 2026, team size 2, San Francisco, and company LinkedIn https://www.linkedin.com/company/sentient-os/home/.
- **Jesai Tarun**, Founder/CEO. LinkedIn https://www.linkedin.com/in/jesai-tarun-37004725a/; bio "Top 10 AI dev on GitHub at 18… Hacked iPadOS onto the iPhone 17 Pro via a bootrom exploit (1M+ views). Writing Tools… (30K+ users, 2.4K+ stars)… AIM India's expert voice on Apple's MLX."
- **Aditya Vellanki**, Founder/CTO. LinkedIn https://www.linkedin.com/in/adityahemanth/, X https://x.com/aditya_vellanki; bio "18… Shipping consumer products since 12, built decentralized protocols at 14…"

GitHub org https://github.com/Sentient-OS-Labs (created 2026-06-09). Repos: `sentient-os` (857★, 98 forks, AGPL-3.0, Swift, last push 2026-12-11), `sentient-os-mcp`, `homebrew-tap`. The top contributors are AdityaHemanthVellanki (162), theJayTea (101) and RushilM007 (28). The GitHub user `theJayTea` describes itself as "Jesai Tarun… Co-founder, Sentient OS."

LinkedIn and X were not opened; they require sign-in or are unreliable signed-out.

**Claimed (YC long description).** "Every night, Sentient's on-device models process your emails, messages, Granola transcripts, files, and more… Our custom inference stack runs on Macs with just 8 GB of RAM." "We've grown over 10x in the last month since our YC launch; and we were top post of the month on r/MacApps." "People at over 200 companies, including Adobe, Cisco, Docusign, and Deloitte…" "We've raised over $1 million from Y Combinator, Afore, Pioneer Fund, 500 Global, and a16z's Scout Fund." The Launch YC post (2026-10-27) says "We're Aditya and Jesai, 18 and 20" and "**10,000+ people already use Sentient**, including users at 130+ companies such as Adobe." The full text is in `source-text/yc-launch-post.txt`.

**Founder and official videos.**

| Video | Facts | Frames (observed) |
|---|---|---|
| YC company-page app video (public signed S3 URL from the page JSON, downloaded within its 60 s validity) | 57.1 s, 720×480, has audio | Both founders on webcam against a beige wall with abstract prints, speaking to camera. No product UI in the 6 sampled frames. The audio was not transcribed (no speech-to-text tool available). |
| "Sentient OS YC Launch", https://www.youtube.com/watch?v=if5vwTbmvVw, channel Aditya Hemanth, 2026-10-27, 67 s | Captions exist only as auto-generated English, and the timedtext endpoint returned 0 bytes | Same cut as the launch film below. Burned-in captions seen: "TO TOUCH GRASS INSTEAD", "IT'S ALMOST MAGICAL", "OUR NEXT MAGICAL EXPERIENCE.", "WITH ITS OWN MOUSE CURSOR.", "6,000 USERS ALREADY LOVE US,", "AND WE HAVE ADOBE"; then a founder at a laptop with "Make something people want." on screen. |
| "We Built an AI That Can Handle Your Boring Work So You Can Touch Grass", https://www.youtube.com/watch?v=ULc8Rwzxb-w, official channel "Sentient OS", 2026-11-09, 67 s, 11,525 views | Description: "Use WATCHED_FULL_VID in-app to unlock Sentient free for life… Built by Aditya and Jesai. This is our launch film." | Outdoor live action in San Francisco. A founder on grass with "TO TOUCH GRASS INSTEAD"; a finger pressing a physical "CMD" keycap prop in the grass; a Slack Double Tap overlay; the beach by the Golden Gate with "THAT'S HOW DOUBLE TAP", "JUST CLICK YOUR"; a Sidekick overlay filling a luma "GTM Marketing Hackathon" registration with "KNOWS YOUR ENTIRE LIFE."; the Palace of Fine Arts with floating r/macapps quote cards, a logo row and "6,000 USERS ALREADY LOVE US,"; it ends on the orb with "OF ON-DEVICE INFERENCE". Kinetic captions are white uppercase with one yellow-highlighted word. |

The 6,000 (launch film) versus 10,000+ (Launch YC post) versus 15,000+ (homepage) user figures come from different dates. All are company claims.

---

## C. Third-party coverage

### C.1 Reddit r/macapps

**Blocked.** Every signed-out Reddit read failed:
- `https://www.reddit.com/r/macapps/search.json?...` returned HTTP 403.
- `https://old.reddit.com/r/macapps/search?...` returned HTTP 302 to `https://old.reddit.com/login/?reason=lor2&dest=…`.
- `https://www.reddit.com/comments/1x3sg0a.json` and `https://api.reddit.com/comments/1x3sg0a` both returned 403.
- Headless Chrome and the T3 incognito preview tab both showed: "You've been blocked by network security. / If you think you've been blocked by mistake, file a ticket below and we'll look into it. / File a ticket".

No access workaround was attempted.

**Observed via the public r/macapps mirror on Telegram (https://t.me/s/macappsbackup?q=sentient).** Three Sentient launch posts, with their titles verbatim:

| Mirror date (UTC) | Reddit link | Title |
|---|---|---|
| 2026-05-02 | https://redd.it/1t19lg8 | "Sentient OS: your Mac & iPhone understand your entire digital life using a custom on-device LLM, overnight while charging. Talk to your data, get proactive reminders, and explore knowledge graphs. Nothing leaves your device. [Free]" |
| 2026-07-20 | https://redd.it/1v18pdf | "[OS] 3 months ago, 2,500 of you joined the waitlist from my post here. Sentient OS is out! An on-device LLM understands your entire life overnight, and you wake up to Proactive Intelligence: your work already done, one click from firing through Computer Use. Free & open source :D" |
| 2026-10-12 | https://redd.it/1x3sg0a → https://www.reddit.com/r/macapps/comments/1x3sg0a/os_3000_of_you_tried_sentient_os_in_july_20_is/ | "[OS] 3,000 of you tried Sentient OS in July. 2.0 is here! An on-device LLM understands your life overnight, so Sentient can take over tasks with its own mouse cursor and write replies in 2 taps. Open source + 1,000 free lifetime codes :D" |

The subreddit's monthly digest, mirrored on 2026-11-15 (https://t.me/s/macappsbackup/23264), lists "Sentient OS 2.0 … *(Lifetime, open source, AI agent that runs a local model overnight on your mail, messages, notes and files, then drafts replies and suggests tasks)* 86v/202c".

The concept changed between posts. In May it was an iPhone and Mac app, with chat with your data, reminders and **knowledge graphs**. By July and October it had become Mac-first, built around computer use and Double Tap.

**Praise and complaints.** The thread comments could not be read, so no Reddit comments are quoted from the source. The only Reddit praise available is the five quotes the company chose for its homepage (section A.2, row 3), which are curated claims.

### C.2 Hacker News

Algolia search `query=sentient os` returned 1,168 hits, and only one was about this product. **Show HN: "Sentient OS – On-device intelligence layer for your entire digital life"**, https://news.ycombinator.com/item?id=47989158, 2026-05-02, 3 points, 2 comments.

The post text, verbatim excerpt: "Hi HN :D I'm 20 and I spent a year building something that shouldn't be possible: a custom on-device vision LLM that processes your entire digital life overnight on a phone… Talk to your entire digital life in natural language… Proactive reminders surfaced from your own data… Knowledge graphs of your entire digital life".

Top comment (complaint, verbatim): "Interesting, but how are you going to monetise this? I wouldn't trust a completely free service at analysing all my data because then I'm the product." Screenshot: `community/hn-show-hn-2026-05-02.png`.

### C.3 Product Hunt

No listing for this product was found. `https://www.producthunt.com/products/sentient-os`, `/posts/sentient-os` and `/search?q=sentient%20os` all returned **HTTP 403** to curl. A web search found only unrelated products named "Sentient" (`producthunt.com/products/sentient-2`, Feb 2025, a different open-source project, and "sentient 4" on hunted.space).

### C.4 GitHub issues (user complaints, verbatim titles, public)

- #385 (closed, 9 comments): "2.7.1 (17) Knowledge sources are a complete mess: Some permission issues, UI cluttered with ChatGPT tasks and apps are unable to connect." The body says: "Granola doesn't work at all… The Outlook connection check succeeds, but the source fails during analysis… Permissions lose persistence."
- #391 (open, 7): "Please consider reverting the Command , keyboard shortcut for Sidekick screen summarisation". The body says: "The Command , keyboard shortcut is the macOS system default for accessing an app's settings window. Now, Sentient OS intercepts that keyboard command…"
- #268 (open, 6): "ERROR: codex_models_manager:: cache."
- #246 (closed, 5): "Keep saying I'm not on ChatGPT Plus"
- #271 (open, 4): "Minor Bugs and Feature Requests". The body says the Analysis and Knowledge Sources tabs list `Desktop`, `Downloads` and `Documents` twice, and that cards disappeared after re-analysis.
- #361 (open, 3): "Some of the sources keep failing"

### C.5 YouTube (signed-out)

The YouTube search "sentient os" mac returned (`community/yt-search-results.png`):

| Video | Channel | Published | Length | Views |
|---|---|---|---|---|
| "Sentient OS Explained: Is It Right for You? (Overnight Mac AI, Fit Check)" | Tech On Cue | 2026-11-04 | 3:21 | 362 |
| "We Built an AI That Can Handle Your Boring Work So You Can Touch Grass" (official) | Sentient OS | | | |
| "These College Kids Solved AI Computer Use (Zero Inference Cost)" | AIM Network | 2026-08-03 | 23:16 | 879 |
| "Free Sentient OS Does What ChatGPT Can't" | ZeroToAI | | 2:55 | |
| "Sentient OS – Personal AI for Mac, Context-Aware Replies & Computer Task Automation" | QUASA | 2026-10-30 | 7:02 | 428 |
| "Sentient OS: AI That Learns Your Life Overnight" | MDVP | | 2:49 | |
| "Your AI Reads Your Emails. This One Runs on Your Mac Instead" | AI Leverage | | | |

Frames captured (UI shown):
- The **AIM Network** interview: both founders and the host seated outdoors in a park, with "POWERED BY CYPHER" and AIM bugs (frame at 87 s).
- **QUASA**: a hand-drawn whiteboard explainer, "What if your Mac did busywork while you slept?" (35 s).
- **Tech On Cue**: a dark slide, "What is Sentient OS? · A personal AI for your Mac" (20 s).

Seeking to later offsets produced YouTube's error card ("Something went wrong. Refresh or try again later. Learn more"), so most third-party frames are missing. The repeated error and duplicate frames were discarded. None of these review videos showed actual app UI in the frames captured. User praise and complaints in YouTube comments were not collected.

---

## Tool errors and blocked items (verbatim)

1. **Accidental app download, then deletion.** `curl -sL https://sentient-os.ai/download` followed `307 → …/releases/download/3.2.9/SentientOS-3.2.9.dmg` and saved 43,185,734 bytes as `download.html` in my temp folder. The file was never opened or run, and I deleted it at once (`rm -f download.html`). Only the redirect header is reported.
2. Playwright hover on the hero download link: `page.hover: Timeout 30000ms exceeded… element is not visible` (the first `a[href="/download"]` is the hidden nav copy). Retried with coordinates, which worked.
3. Homepage proactive "read the draft" click: `page.click: Timeout 4000ms exceeded.` The deck animates under the pointer. The /team page equivalent worked.
4. /team "Watch it work": `locator.scrollIntoViewIfNeeded: Timeout 30000ms exceeded.` As a result, `site-64` shows the expenses window before the run.
5. ffmpeg contact-sheet labels: `Fontconfig error: Cannot load default config file: File not found` followed by `Segmentation fault`. Unlabelled sheets were used instead. These were internal review aids only.
6. YouTube embeds via `page.setContent`: "Video player configuration error / Error 153 / Watch video on YouTube" (no referrer). Switched to watch pages.
7. YouTube seeks on the watch page: "Something went wrong. Refresh or try again later. Learn more" on later offsets. Real-time playback capture stalled at about 40 s (`ULc8Rwzxb-w`) and about 45 s (`if5vwTbmvVw`), and the background job was stopped. No orphaned headless Chrome processes remained.
8. YouTube captions: the `timedtext` baseUrl with `&fmt=json3` returned **0 bytes** for both official videos, so no transcripts.
9. Reddit: see section C.1 (403, login redirect, "You've been blocked by network security.").
10. Product Hunt: HTTP 403 on all three URLs.
11. Instagram: no blocks. The sign-up dialog was closed through `[role=dialog] [aria-label=Close]`. The players are `blob:` MSE streams, so no MP4 was downloaded; frames are element screenshots.
12. GitHub API issue listing: `UnicodeEncodeError: 'utf-8' codec can't encode character '\udc9d'` while printing one title. The listing was truncated after #343, but the counts and titles above are complete for what printed.

## Not done

- LinkedIn, X and Threads profiles were not opened.
- No transcript exists for any video.
- Reddit comment text could not be read.
- The Windows alpha form was not submitted, and no app was installed.
- Note: `docs/research/sentient-os/assets/repo/` (about 35 MB) was **not** created by this capture; another agent is writing there. My three folders total about 53 MB.

---

## Image index

### assets/site/

| File | Caption | Source URL | Saved (UTC) |
|---|---|---|---|
| `site-01-home-hero.png` | Homepage hero: "Backed by Y Combinator", headline, sub-copy, Download for macOS + Try the Windows alpha buttons, glowing particle orb inside a thin ring | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-02-home-hero-download-hover.png` | Hero with pointer hovering the white "Download for macOS" pill (halo glow state) | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-03-home-homebrew-dropdown.png` | "Install with Homebrew" disclosure opened: brew command with copy button | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-04-home-windows-alpha-invite-modal.png` | "Join the Windows alpha invite list" modal over blurred page (email field, Request an invite). Not submitted. | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-05-home-nav-pill-hover.png` | Centered pill nav (Privacy at the Core / Use Cases / For Teams) with hover state | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-06-home-sidekick-notch-demo.png` | Sidekick card: autoplaying demo of a job application form, notch status pill at top, copy on right | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-07-home-double-tap-demo.png` | Double Tap card: Gmail reply demo with drafted text; copy on right | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-08-home-social-proof-counter-reddit-logos.png` | Social proof band: odometer counter "15,000+ Mac users. And counting.", r/macapps "Top post of the month", marquee of Reddit quote cards and company logos | https://sentient-os.ai/ | 2026-12-21 17:20 |
| [site-09-home-overnight-0300am-clock.png](assets/site/site-09-home-overnight-0300am-clock.png) | Overnight section start: green seven-segment "03:00 AM" clock (Digital Numbers font) and "It did the catching up while you slept." | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-10-home-overnight-source-icons-on-grid.png` | Source chips (Notes, Emails, Messages, Calendar, Files, Screenshots) floating over a 3D wireframe funnel grid | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-11-home-overnight-icons-funnel-in.png` | Scroll-scrubbed: app icons (Slack, Calendar, etc.) dropping into the funnel | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-12-home-overnight-icons-converge.png` | Icons converging at the funnel throat | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-13-home-overnight-portal.png` | Funnel resolves into a circular portal with glassy photo icon | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-14-home-overnight-orb.png` | Portal becomes the iridescent particle orb (brand object) | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-15-home-overnight-orb-copy.png` | Orb with split copy: "Sentient's on-device model reads your local sources." / "Your knowledge comes together overnight, ready to help with the day ahead." | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-16-home-knowledge-source-chips.png` | Source chip row above the Knowledge window mock | https://sentient-os.ai/ | 2026-12-21 17:20 |
| [site-17-home-knowledge-window-readme.png](assets/site/site-17-home-knowledge-window-readme.png) | Knowledge window mock (macOS window chrome, file tree, README.md "Personal knowledge", CONNECTED NOTES rail) | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-18-home-knowledge-window-interface-taste.png` | Knowledge window after clicking "Interface taste.md" | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-19-home-knowledge-window-writingstyle.png` | Knowledge window after clicking "writingstyle.md" | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-20-home-one-understanding-three-ways.png` | "One understanding / Three ways to get on with life." with three mini illustrations (When you ask / In two taps / Before you ask) | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-21-home-usecase-sticky-tabs-sidekick.png` | Use-case section: sticky top tab bar with three illustrated tabs; Sidekick panel | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-22-home-usecase-sidekick-fill-forms.png` | Sidekick list item "02 Fill out forms" selected; tax form demo | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-23-home-usecase-sidekick-order-items.png` | "04 Order items" selected; iMessage request demo | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-24-home-usecase-double-tap-email.png` | Double Tap panel "Exactly what you'd have written. In two taps." with email demo | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-25-home-usecase-double-tap-slack.png` | "02 Reply to coworkers" selected (Slack demo) | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-26-home-usecase-double-tap-imessage.png` | "03 Don't ghost people" selected (iMessage demo) | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-27-home-proactive-card-ghosted-carl.png` | Proactive intelligence: stacked card "You ghosted Carl." with "Reply & add the meeting to your cal?" pill | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-28-home-proactive-card-canva-renewal.png` | Card deck advanced: "You signed up for Canva Pro to make one birthday invite." | https://sentient-os.ai/#use-cases | 2026-12-21 17:20 |
| `site-29-home-privacy-section.png` | "Personal AI. Privacy at its core." with chip render and three feature cards | https://sentient-os.ai/#privacy | 2026-12-21 17:20 |
| `site-30-home-teams-breaker.png` | "The work between the work adds up." card over radial purple light-ray burst | https://sentient-os.ai/ | 2026-12-21 17:20 |
| `site-31-home-faq.png` | "Before you make it yours." two-column FAQ accordion | https://sentient-os.ai/#faq-section | 2026-12-21 17:20 |
| `site-32-home-faq-expanded.png` | FAQ with an item expanded | https://sentient-os.ai/#faq-section | 2026-12-21 17:20 |
| `site-33-home-lifetime-offer-footer.png` | "Use FINAL_1000 in-app. Keep Sentient free for life." over dot-matrix fade, footer CTA | https://sentient-os.ai/#lifetime-offer | 2026-12-21 17:20 |
| `site-34-home-footer.png` | Footer: "Your Mac, a little more sentient.", buttons, brew command, links | https://sentient-os.ai/ | 2026-12-21 17:20 |
| [site-40-privacy-core-hero-dataflow.png](assets/site/site-40-privacy-core-hero-dataflow.png) | /privacy-core hero with lock icon and data-flow diagram (Your Mac 3:00 AM sources -> on-device model -> privacy-filtered summaries -> your choice) | https://sentient-os.ai/privacy-core | 2026-12-21 17:21 |
| `site-41-privacy-core-knowledge-you-own.png` | "What it knows about you. Yours to open. Yours to edit." with Knowledge window | https://sentient-os.ai/privacy-core#your-knowledge | 2026-12-21 17:21 |
| `site-42-privacy-core-your-choice-of-ai.png` | "You choose what puts your knowledge to work." Local model / Your cloud provider segmented control | https://sentient-os.ai/privacy-core#your-ai | 2026-12-21 17:21 |
| `site-43-privacy-core-cloud-provider-toggle.png` | Segmented control switched to "Your cloud provider" | https://sentient-os.ai/privacy-core#your-ai | 2026-12-21 17:21 |
| `site-44-privacy-core-zero-data-retention-open-source.png` | "Fast replies. Privacy built in." ZDR card and "See how we built it." open-source card | https://sentient-os.ai/privacy-core | 2026-12-21 17:21 |
| `site-45-privacy-core-faq.png` | "Your controls, explained." FAQ grid | https://sentient-os.ai/privacy-core | 2026-12-21 17:21 |
| `site-46-privacy-core-faq-usage-info-expanded.png` | FAQ with "What usage information does Sentient collect?" expanded | https://sentient-os.ai/privacy-core | 2026-12-21 17:21 |
| `site-50-privacy-policy-top.png` | /privacy policy top (long-form text page) | https://sentient-os.ai/privacy | 2026-12-21 17:21 |
| `site-51-privacy-policy-middle.png` | /privacy policy middle | https://sentient-os.ai/privacy | 2026-12-21 17:21 |
| `site-60-teams-hero.png` | /team ("For Teams") hero "Your team has better things to do." | https://sentient-os.ai/team | 2026-12-21 17:21 |
| `site-61-teams-double-tap-demo.png` | Teams: "15 unreads each morning." interactive illustrated Double Tap conversation | https://sentient-os.ai/team#team-replies | 2026-12-21 17:21 |
| `site-62-teams-double-tap-example-2.png` | Teams Double Tap after selecting "Where did we land on this?" | https://sentient-os.ai/team#team-replies | 2026-12-21 17:21 |
| `site-63-teams-sidekick-demo.png` | Teams: "Finish this for me." Sidekick section with tabs File my expenses / Update the CRM / Finish this form | https://sentient-os.ai/team#team-handoff | 2026-12-21 17:21 |
| `site-64-teams-sidekick-expenses-window.png` | Illustrated expenses web app inside a Mac window mock | https://sentient-os.ai/team#team-handoff | 2026-12-21 17:21 |
| `site-65-teams-proactive-good-morning-dashboard.png` | Teams: "Good morning." proactive dashboard mock with five suggestion cards | https://sentient-os.ai/team#team-proactive | 2026-12-21 17:21 |
| `site-66-teams-proactive-after-send.png` | After clicking "Should I send it?": card shows "Follow-up sent" | https://sentient-os.ai/team#team-proactive | 2026-12-21 17:21 |
| [site-67-teams-proactive-read-plan.png](assets/site/site-67-teams-proactive-read-plan.png) | After clicking "read the plan": plan sheet "Before the trial renews" | https://sentient-os.ai/team#team-proactive | 2026-12-21 17:21 |
| `site-68-teams-privacy-cta.png` | Teams privacy trio and "For a limited time, our first teams get all of Sentient for free." | https://sentient-os.ai/team | 2026-12-21 17:21 |
| `site-m00-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #00 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m01-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #01 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m02-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #02 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m03-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #03 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m05-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #05 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m06-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #06 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m08-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #08 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m09-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #09 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m11-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #11 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m13-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #13 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m15-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #15 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m17-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #17 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `site-m18-home-mobile-390.png` | Homepage at 390 px mobile width (iPhone UA, 2x), viewport shot #18 | https://sentient-os.ai/ | 2026-12-21 17:21 |
| `video-doubletap-email-db1-f1-t0.63s.png` | Double Tap demo video "email-db1", frame 1 at 0.63 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/email-db1.mp4 | 2026-12-21 17:19 |
| `video-doubletap-email-db1-f2-t1.89s.png` | Double Tap demo video "email-db1", frame 2 at 1.89 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/email-db1.mp4 | 2026-12-21 17:19 |
| [video-doubletap-email-db1-f3-t3.15s.png](assets/site/video-doubletap-email-db1-f3-t3.15s.png) | Double Tap demo video "email-db1", frame 3 at 3.15 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/email-db1.mp4 | 2026-12-21 17:19 |
| `video-doubletap-email-db1-f4-t4.4s.png` | Double Tap demo video "email-db1", frame 4 at 4.4 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/email-db1.mp4 | 2026-12-21 17:19 |
| `video-doubletap-imsgdb-new-f1-t0.7s.png` | Double Tap demo video "imsgdb-new", frame 1 at 0.7 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/imsgdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-imsgdb-new-f2-t2.11s.png` | Double Tap demo video "imsgdb-new", frame 2 at 2.11 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/imsgdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-imsgdb-new-f3-t3.52s.png` | Double Tap demo video "imsgdb-new", frame 3 at 3.52 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/imsgdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-imsgdb-new-f4-t4.93s.png` | Double Tap demo video "imsgdb-new", frame 4 at 4.93 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/imsgdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-slackdb-new-f1-t0.76s.png` | Double Tap demo video "slackdb-new", frame 1 at 0.76 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/slackdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-slackdb-new-f2-t2.28s.png` | Double Tap demo video "slackdb-new", frame 2 at 2.28 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/slackdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-slackdb-new-f3-t3.79s.png` | Double Tap demo video "slackdb-new", frame 3 at 3.79 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/slackdb-new.mp4 | 2026-12-21 17:19 |
| `video-doubletap-slackdb-new-f4-t5.31s.png` | Double Tap demo video "slackdb-new", frame 4 at 5.31 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/doubletap/slackdb-new.mp4 | 2026-12-21 17:19 |
| `video-hero-mobile-orb-t4s.png` | Mobile hero orb loop video, frame at 4 s | https://sentient-os.ai/hero/mobile-orb.mp4 | 2026-12-21 17:19 |
| `video-sidekick-amazon-demo-f1-t0.81s.png` | Sidekick demo video "amazon-demo", frame 1 at 0.81 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/amazon-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-amazon-demo-f2-t2.44s.png` | Sidekick demo video "amazon-demo", frame 2 at 2.44 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/amazon-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-amazon-demo-f3-t4.06s.png` | Sidekick demo video "amazon-demo", frame 3 at 4.06 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/amazon-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-amazon-demo-f4-t5.68s.png` | Sidekick demo video "amazon-demo", frame 4 at 5.68 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/amazon-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-amazon-demo-f5-t7.31s.png` | Sidekick demo video "amazon-demo", frame 5 at 7.31 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/amazon-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-book-flight-demo-f1-t0.86s.png` | Sidekick demo video "book-flight-demo", frame 1 at 0.86 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/book-flight-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-book-flight-demo-f2-t2.57s.png` | Sidekick demo video "book-flight-demo", frame 2 at 2.57 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/book-flight-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-book-flight-demo-f3-t4.28s.png` | Sidekick demo video "book-flight-demo", frame 3 at 4.28 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/book-flight-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-book-flight-demo-f4-t5.99s.png` | Sidekick demo video "book-flight-demo", frame 4 at 5.99 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/book-flight-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-book-flight-demo-f5-t7.7s.png` | Sidekick demo video "book-flight-demo", frame 5 at 7.7 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/book-flight-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-job-application-demo-f1-t0.78s.png` | Sidekick demo video "job-application-demo", frame 1 at 0.78 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/job-application-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-job-application-demo-f2-t2.34s.png` | Sidekick demo video "job-application-demo", frame 2 at 2.34 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/job-application-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-job-application-demo-f3-t3.9s.png` | Sidekick demo video "job-application-demo", frame 3 at 3.9 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/job-application-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-job-application-demo-f4-t5.46s.png` | Sidekick demo video "job-application-demo", frame 4 at 5.46 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/job-application-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-job-application-demo-f5-t7.02s.png` | Sidekick demo video "job-application-demo", frame 5 at 7.02 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/job-application-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-junk-email-unsubscribing-f1-t0.86s.png` | Sidekick demo video "junk-email-unsubscribing", frame 1 at 0.86 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/junk-email-unsubscribing-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-junk-email-unsubscribing-f2-t2.59s.png` | Sidekick demo video "junk-email-unsubscribing", frame 2 at 2.59 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/junk-email-unsubscribing-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-junk-email-unsubscribing-f3-t4.31s.png` | Sidekick demo video "junk-email-unsubscribing", frame 3 at 4.31 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/junk-email-unsubscribing-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-junk-email-unsubscribing-f4-t6.03s.png` | Sidekick demo video "junk-email-unsubscribing", frame 4 at 6.03 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/junk-email-unsubscribing-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-junk-email-unsubscribing-f5-t7.76s.png` | Sidekick demo video "junk-email-unsubscribing", frame 5 at 7.76 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/junk-email-unsubscribing-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-tax-filing-demo-f1-t0.83s.png` | Sidekick demo video "tax-filing-demo", frame 1 at 0.83 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/tax-filing-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-tax-filing-demo-f2-t2.48s.png` | Sidekick demo video "tax-filing-demo", frame 2 at 2.48 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/tax-filing-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-tax-filing-demo-f3-t4.13s.png` | Sidekick demo video "tax-filing-demo", frame 3 at 4.13 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/tax-filing-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-tax-filing-demo-f4-t5.79s.png` | Sidekick demo video "tax-filing-demo", frame 4 at 5.79 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/tax-filing-demo-h264.mp4 | 2026-12-21 17:19 |
| `video-sidekick-tax-filing-demo-f5-t7.44s.png` | Sidekick demo video "tax-filing-demo", frame 5 at 7.44 s (ffmpeg from public MP4) | https://sentient-os.ai/demos/sidekick/tax-filing-demo-h264.mp4 | 2026-12-21 17:19 |

### assets/instagram/

| File | Caption | Source URL | Saved (UTC) |
|---|---|---|---|
| `ig-00-rishi16x-profile-signed-out.png` | @rishi16x profile, signed out, after closing the sign-up dialog. Bio: "building @commonplace.so / serif fonts and a lot of beige." | https://www.instagram.com/rishi16x/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t009.6s.png` | Reel frame at 9.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t028.9s.png` | Reel frame at 28.9 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t048.2s.png` | Reel frame at 48.2 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t067.5s.png` | Reel frame at 67.5 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t086.8s.png` | Reel frame at 86.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t106.1s.png` | Reel frame at 106.1 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t125.4s.png` | Reel frame at 125.4 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-01-2026-12-21-commonplace-birthday-story-t144.7s.png` | Reel frame at 144.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DhLAXuIguQj/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t00007s.png` | Reel frame at 7.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t020.9s.png` | Reel frame at 20.9 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t034.9s.png` | Reel frame at 34.9 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t048.8s.png` | Reel frame at 48.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t062.8s.png` | Reel frame at 62.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t076.7s.png` | Reel frame at 76.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t090.7s.png` | Reel frame at 90.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-02-2026-12-07-frictionless-organize-t104.6s.png` | Reel frame at 104.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DgqV7ztzntK/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t004.9s.png` | Reel frame at 4.9 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t014.6s.png` | Reel frame at 14.6 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t024.4s.png` | Reel frame at 24.4 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t034.1s.png` | Reel frame at 34.1 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t043.9s.png` | Reel frame at 43.9 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t053.6s.png` | Reel frame at 53.6 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t063.4s.png` | Reel frame at 63.4 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-03-2026-12-12-collab-commonplace-launch-film-t073.1s.png` | Reel frame at 73.1 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/Dg3FbmJxn7V/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t00004s.png` | Reel frame at 4.0 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t011.9s.png` | Reel frame at 11.9 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t019.8s.png` | Reel frame at 19.8 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| [ig-04-2026-12-11-collab-self-organizing-home-t027.8s.png](assets/instagram/ig-04-2026-12-11-collab-self-organizing-home-t027.8s.png) | Reel frame at 27.8 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t035.7s.png` | Reel frame at 35.7 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t043.6s.png` | Reel frame at 43.6 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t051.5s.png` | Reel frame at 51.5 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-04-2026-12-11-collab-self-organizing-home-t059.5s.png` | Reel frame at 59.5 s (element screenshot of signed-out player) | https://www.instagram.com/commonplace.so/reel/DgzXYXiRCzm/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t00045s.png` | Reel frame at 45.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t004.1s.png` | Reel frame at 4.1 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t012.3s.png` | Reel frame at 12.3 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t020.5s.png` | Reel frame at 20.5 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t028.6s.png` | Reel frame at 28.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t036.8s.png` | Reel frame at 36.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t053.2s.png` | Reel frame at 53.2 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-05-2026-10-29-interface-montage-t061.4s.png` | Reel frame at 61.4 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t00085s.png` | Reel frame at 85.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t00116s.png` | Reel frame at 116.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t007.7s.png` | Reel frame at 7.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t023.2s.png` | Reel frame at 23.2 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t038.7s.png` | Reel frame at 38.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t054.1s.png` | Reel frame at 54.1 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t069.6s.png` | Reel frame at 69.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-06-2026-10-28-organization-pitch-t100.5s.png` | Reel frame at 100.5 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t00070s.png` | Reel frame at 70.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t006.4s.png` | Reel frame at 6.4 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t019.1s.png` | Reel frame at 19.1 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t031.8s.png` | Reel frame at 31.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t044.6s.png` | Reel frame at 44.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t057.3s.png` | Reel frame at 57.3 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t082.8s.png` | Reel frame at 82.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-07-2026-09-10-one-box-pitch-t095.5s.png` | Reel frame at 95.5 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t00072s.png` | Reel frame at 72.0 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t006.5s.png` | Reel frame at 6.5 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t019.6s.png` | Reel frame at 19.6 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t032.7s.png` | Reel frame at 32.7 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t045.8s.png` | Reel frame at 45.8 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t058.9s.png` | Reel frame at 58.9 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t085.1s.png` | Reel frame at 85.1 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |
| `ig-08-2026-04-27-remember-original-pitch-t098.2s.png` | Reel frame at 98.2 s (element screenshot of signed-out player) | https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/ | 2026-12-21 17:25 |

### assets/community/

| File | Caption | Source URL | Saved (UTC) |
|---|---|---|---|
| `github-readme-double-tap-gif-f1-t2.2s.png` | README double-tap.gif frame 1 at 2.2 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/double-tap.gif | 2026-12-21 17:41 |
| `github-readme-double-tap-gif-f2-t6.6s.png` | README double-tap.gif frame 2 at 6.6 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/double-tap.gif | 2026-12-21 17:41 |
| `github-readme-double-tap-gif-f3-t10.9s.png` | README double-tap.gif frame 3 at 10.9 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/double-tap.gif | 2026-12-21 17:41 |
| `github-readme-double-tap-gif-f4-t15.3s.png` | README double-tap.gif frame 4 at 15.3 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/double-tap.gif | 2026-12-21 17:41 |
| `github-readme-hero.png` | README hero image | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/hero.jpg | 2026-12-21 17:40 |
| `github-readme-knowledge.png` | README knowledge image | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/knowledge.jpg | 2026-12-21 17:40 |
| `github-readme-overnight.png` | README overnight image | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/overnight.png | 2026-12-21 17:40 |
| `github-readme-proactive.png` | README proactive image | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/proactive.jpg | 2026-12-21 17:40 |
| `github-readme-sidekick-gif-f1-t1.4s.png` | README sidekick.gif frame 1 at 1.4 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/sidekick.gif | 2026-12-21 17:40 |
| `github-readme-sidekick-gif-f2-t4.1s.png` | README sidekick.gif frame 2 at 4.1 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/sidekick.gif | 2026-12-21 17:40 |
| `github-readme-sidekick-gif-f3-t6.8s.png` | README sidekick.gif frame 3 at 6.8 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/sidekick.gif | 2026-12-21 17:40 |
| `github-readme-sidekick-gif-f4-t9.5s.png` | README sidekick.gif frame 4 at 9.5 s | https://github.com/Sentient-OS-Labs/sentient-os/blob/main/.github/readme/sidekick.gif | 2026-12-21 17:40 |
| `github-repo-page.png` | GitHub repo page (857 stars, AGPL-3.0, Swift) | https://github.com/Sentient-OS-Labs/sentient-os | 2026-12-21 17:41 |
| `hn-show-hn-2026-05-02.png` | Show HN thread, 2026-05-02, 3 points / 2 comments | https://news.ycombinator.com/item?id=47989158 | 2026-12-21 17:41 |
| `yc-app-video-f1-t4.8s.png` | YC company-page app video (founders to camera), frame 1 at 4.8 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-app-video-f2-t14.3s.png` | YC company-page app video (founders to camera), frame 2 at 14.3 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-app-video-f3-t23.8s.png` | YC company-page app video (founders to camera), frame 3 at 23.8 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-app-video-f4-t33.3s.png` | YC company-page app video (founders to camera), frame 4 at 33.3 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-app-video-f5-t42.9s.png` | YC company-page app video (founders to camera), frame 5 at 42.9 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-app-video-f6-t52.4s.png` | YC company-page app video (founders to camera), frame 6 at 52.4 s | https://www.ycombinator.com/companies/sentient-os (signed app_video.mp4 URL) | 2026-12-21 17:26 |
| `yc-company-page-2.png` | YC company page scrolled (founders) | https://www.ycombinator.com/companies/sentient-os | 2026-12-21 17:41 |
| `yc-company-page.png` | YC company directory page (Fall 2026, team size 2) | https://www.ycombinator.com/companies/sentient-os | 2026-12-21 17:41 |
| `yc-launch-post-2.png` | Launch YC post scrolled | https://www.ycombinator.com/launches/WUE-sentient-os-on-device-ai-that-knows-you-and-takes-over-your-work | 2026-12-21 17:41 |
| `yc-launch-post.png` | Launch YC post (2026-10-27) | https://www.ycombinator.com/launches/WUE-sentient-os-on-device-ai-that-knows-you-and-takes-over-your-work | 2026-12-21 17:41 |
| `yt-aim-interview-NsVZzJ5ESV4-t0087s.png` | YouTube aim-interview frame at 87 s | https://www.youtube.com/watch?v=NsVZzJ5ESV4&t=87 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0003s.png` | YouTube founder-yc-launch frame at 3 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=3 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0010s.png` | YouTube founder-yc-launch frame at 10 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=10 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0017s.png` | YouTube founder-yc-launch frame at 17 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=17 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0024s.png` | YouTube founder-yc-launch frame at 24 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=24 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0031s.png` | YouTube founder-yc-launch frame at 31 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=31 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0038s.png` | YouTube founder-yc-launch frame at 38 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=38 | 2026-12-21 17:40 |
| `yt-founder-yc-launch-if5vwTbmvVw-t0045s.png` | YouTube founder-yc-launch frame at 45 s | https://www.youtube.com/watch?v=if5vwTbmvVw&t=45 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0003s.png` | YouTube official-launch-film frame at 3 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=3 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0009s.png` | YouTube official-launch-film frame at 9 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=9 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0015s.png` | YouTube official-launch-film frame at 15 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=15 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0021s.png` | YouTube official-launch-film frame at 21 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=21 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0027s.png` | YouTube official-launch-film frame at 27 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=27 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0033s.png` | YouTube official-launch-film frame at 33 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=33 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0040s.png` | YouTube official-launch-film frame at 40 s | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=40 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0050s-orb-ending.png` | YouTube official-launch-film frame at 50 s (ending orb card) | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=50 | 2026-12-21 17:40 |
| `yt-official-launch-film-ULc8Rwzxb-w-t0062s-orb-ending.png` | YouTube official-launch-film frame at 62 s (ending orb card) | https://www.youtube.com/watch?v=ULc8Rwzxb-w&t=62 | 2026-12-21 17:40 |
| `yt-quasa-review-8hMKLX_8dWE-t0035s.png` | YouTube quasa-review frame at 35 s | https://www.youtube.com/watch?v=8hMKLX_8dWE&t=35 | 2026-12-21 17:40 |
| `yt-search-results.png` | YouTube search results for "sentient os" mac (signed out) | https://www.youtube.com/results?search_query=%22sentient+os%22+mac | 2026-12-21 17:41 |
| `yt-techoncue-explainer-vVVdCnKf3fs-t0020s.png` | YouTube techoncue-explainer frame at 20 s | https://www.youtube.com/watch?v=vVVdCnKf3fs&t=20 | 2026-12-21 17:40 |
