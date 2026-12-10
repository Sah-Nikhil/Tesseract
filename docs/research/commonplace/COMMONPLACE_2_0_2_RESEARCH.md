# Commonplace 2.0.2 and Tesseract

10 December 2026. Commonplace Android 2.0.2, build 45, compared with the [November review](COMMONPLACE_RESEARCH.md) of Android 1.5.4, build 28. Tesseract comparison uses `main` at `b300e237` (release v0.17.0). Commonplace was inspected on Android. Tesseract findings come from current code and project records.

**Most useful finding.** A scoped instruction changed one expense. History named the assistant and the changed field, and opened the edited record. Tesseract now has history for Note edits. The bigger opportunity is to let users inspect filing and Tag changes across Objects after Sync.

## What changed

Commonplace now puts one ongoing conversation at the center of capture, instructions and questions. Home is designed around things that need attention. Library gives the resulting records a place to browse. The November app already accepted these inputs through a composer, filed them into pages, and answered questions. The 2.0 release makes the relationship between those activities easier to see. [November phone walkthrough](commonplace-phone.md), [Apple version history](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562).

| Area | November baseline | December release and public claims |
| --- | --- | --- |
| Conversation | Home had a persistent composer, a separate Captures button, and access to Chats through the menu. A capture detail could link to its output. | Apple attributes the redesign around one ongoing conversation to iOS 2.0.1, dated 6 December. Google Play describes saving, asking questions and updating related records from one conversation. |
| Home | The test account showed a daily summary, recent pages and pinned pages. A test intended to populate Home was still filing at the last check. | The site promotes In progress, Habits, Happening now and Up next. It also depicts reminders, proactive questions and actions that update Library records. |
| Library | The phone already had Pages, Agenda and Bits, Personal and other Spaces, and pinning. | Apple describes a redesigned Library. The site describes Spaces and frequently used pages near the top. Spaces themselves predate the redesign. |
| Sidebar | Timeline, Chats, Recent captures, Files and photos, Feedback and Settings. | Chat has a top-level tab. The sidebar adds a Pro entry, History, Archive and Legacy data, and retains Timeline and Files and photos. |
| Search | Global results included Pages and Bits. Captures had their own search. | The same query can show a parent page and matching user and assistant messages. History has a separate search field. |
| Polish and reliability | The previous review observed slow filing in some samples, one empty citation sheet and no confirmed notification delivery. | Release notes mention chat layout, long page names, page building and reminders. Google Play also lists calendar import and overlapping message bubble fixes. These are developer release notes, without a measured reliability result. |

Sources for the December release include the [Commonplace homepage](https://commonplace.so/), [Google Play listing updated 8 December](https://play.google.com/store/apps/details?id=com.rishi.commonplace), [Apple version history](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562), and [Apple's 2.0.2 release record dated 7 December](https://itunes.apple.com/lookup?id=6791283562&country=us).

## Android walkthrough

The phone showed a segmented Chat, Home and Library control. Menu and Search flank it. The same bottom composer appears on all three screens. The screenshots cover the test account. Black bars cover identifying details and the phone status bar.

- **Home** opened on a quiet day with `nothing for today`, the date and the composer. The November build put recent pages on this screen. The December account instead showed its pinned page in Library. [December Home](commonplace-assets/update-2.0.2/01-home.png), [November Home](commonplace-assets/phone/02-home.png).
- **Chat** explained what the new Home and Library are for in the conversation itself. It offered to reorganize the existing Library, with `Go ahead` and `Not now`. It also said users could ask to revert changes. The offer demonstrates an explicit choice and a promise of reversal. Its presence does not establish what it would move or whether it could preserve edits made later. [Upgrade prompt](commonplace-assets/update-2.0.2/02-chat-migration-offer.png).
- **Library** listed Personal with eight pages and Studies with one. The Biology exam review page still appeared in Pinned, where it was placed in November. Inside Personal, the eight pages included Test expenses, Test tickets and Test meals. `Coming up` showed a reminder dated 18 November and a weekly item dated 7 December, though Home showed 10 December. The labels alone do not establish the agenda's date rules. [December Library](commonplace-assets/update-2.0.2/03-library.png), [Personal](commonplace-assets/update-2.0.2/18-personal-space.png), [November pin](commonplace-assets/phone/67-library-pinned.png).

![Commonplace 2.0.2 offers to reorganize the existing Library from Chat](commonplace-assets/update-2.0.2/02-chat-migration-offer.png)

### Correct an expense and inspect the change

The existing fictional Test expenses page provided a before-and-after check. Its composer said `About Test expenses`. A contextual instruction changed Oak Market from USD 8 to USD 9. Maple Cafe stayed at USD 12. Chat confirmed the correction. History showed an assistant edit to Amount. Opening that event led to the Oak Market record with USD 9. Its composer then said `About Oak Market`. This establishes a working link from a recorded assistant change to the edited record for this example. [Before the correction](commonplace-assets/update-2.0.2/04-test-expenses-before.png), [edited amount](commonplace-assets/update-2.0.2/05-oak-market-after.png), [updated expense list](commonplace-assets/update-2.0.2/06-test-expenses-after.png).

The next message asked to undo the last change and explicitly supplied the original USD 8. The live expense page confirmed that Oak Market was back to USD 8 and Maple Cafe was still USD 12. History logged `Assistant · Undone` for Oak Market as a separate event. The request included the old value, so this test leaves open whether the assistant can recover it on its own or preserve a later edit. [Both chat turns](commonplace-assets/update-2.0.2/07-chat-edit-and-restore.png), [History](commonplace-assets/update-2.0.2/10-history.png).

![History identifies the assistant, event, affected field and page](commonplace-assets/update-2.0.2/10-history.png)

The November expense capture also remained readable. It showed the original text, the filing summary, both records and their parent page. The old Blue Lantern test, which still showed `Filing` in November, remained readable as a source. Its detail showed the original text and no filed result. [November expense source reopened in 2.0.2](commonplace-assets/update-2.0.2/12-legacy-expense-source.png), [Blue Lantern source](commonplace-assets/update-2.0.2/11-legacy-capture.png).

### Sidebar and older records

Chat, Home and Library opened the same sidebar. It starts with a Commonplace Pro card, then Timeline, Files and photos, History, Archive and Legacy data. Feedback and Settings sit at the bottom. The November sidebar put Chats and Recent captures beside Timeline and Files and photos. Chat now has its own tab. History gives recent changes a named destination, while Legacy data provides a route to old material. [December sidebar](commonplace-assets/update-2.0.2/16-menu.png), [November sidebar](commonplace-assets/phone/03-menu.png).

`Legacy data` showed 20 Captures and seven Chats. The expense capture still linked to the live page. The old expense chat also had a linked-record sheet, and its options offered Delete. History shows the assistant's new operations, including which field changed. The old chat and capture remain useful when the person needs the original wording. [Old expense source](commonplace-assets/update-2.0.2/12-legacy-expense-source.png), [old chat options](commonplace-assets/update-2.0.2/17-legacy-chat-options.png).

### Create a reminder for the same day

The fictional `Review blue lantern` reminder was saved for 17:00 on Thursday, 10 December. Home then showed its title, time, note and completion icon where it had previously said `nothing for today`. An explicitly scheduled reminder appeared on the redesigned Home on the right day. Automatic suggestions and habits remain unverified. [Empty Home](commonplace-assets/update-2.0.2/01-home.png), [Home with a reminder](commonplace-assets/update-2.0.2/09-home-reminder.png).

The inline Chat link opened the reminder. Its detail put `Done` first, followed by `+15 min`, `+1 hour` and `Tomorrow`. It also offered a custom reschedule and displayed `No notification`. The fictional reminder remains active in the test account. [Reminder detail](commonplace-assets/update-2.0.2/08-fictional-reminder-detail.png).

### Search across records and the conversation

The magnifier opens a full-screen `Search your stuff` field with the keyboard ready. `Oak Market` returned one Pages result, grouped under Test expenses, and four Messages. The message results showed both what was requested and what the assistant said it did. The page result opened the live expense list with USD 8 and USD 12. `zzqvfictional987` showed `No matches found`. November global search found Pages and Bits in separate groups, and capture search had its own field. Searching recent chat turns beside filed material is useful when someone remembers a request better than a record title. [December empty Search](commonplace-assets/update-2.0.2/13-search-empty.png), [results](commonplace-assets/update-2.0.2/14-search-oak.png), [no matches](commonplace-assets/update-2.0.2/15-search-miss.png), [November Page result](commonplace-assets/phone/28-global-search-books.png), [November Bit result](commonplace-assets/phone/76-thought-search.png).

History has its own search field. `Oak Market` showed the two December actions and the original November capture grouped as four changes. The filters offer record type, actor and action. Record types include Reminders, Pages and lists, and Questions. Actor choices are Anyone, You and Assistant. Actions include completion, dismissal, edits, rescheduling, archive, restore and undo. The filter choices were inspected. The query verified the unfiltered history search. [History results](commonplace-assets/update-2.0.2/21-history-search.png), [action filters](commonplace-assets/update-2.0.2/20-history-action-filters.png).

## Website and store listings

### Website

The homepage retains the cloud artwork, headline, and comparison to texting yourself. Its opening phone image changed. November showed a beige Home with separate controls, a gym grid and a payment follow-up. The current blue-gray iPhone image shows the Chat, Home and Library selector, reading progress, habits and classes. The rest of the homepage follows capture, automatic filing, Spaces, connected records, contextual answers and timely follow-up. The Home section illustrates in-progress work, habits, current events and upcoming items. The live Android test confirmed that a same-day reminder can appear on Home. [Current homepage](https://commonplace.so/), [November homepage capture](source-assets/public/home.png), [November proactive Home capture](source-assets/public/proactive-home.png).

The Notion comparison still uses Maya's tutoring example to show one payment and appointment update across the person page, session log and schedule. The hero images changed from Home and Expenses to Workouts and Home. The comparison still directs teams that need shared documents, permissions and a wiki toward Notion. [Current Notion comparison](https://commonplace.so/notion-alternative/), [November comparison capture](source-assets/public/notion-alternative.png), [November connected update capture](source-assets/public/connected-update.png).

The current site uses the same Home artwork in the two pages. Workouts retains the grid in a dedicated page and puts today's exercise list below it. This is a useful design cue for the proposed daily view. Show one or two useful facts on Home and open the underlying detailed view when tapped. [Current website Home mock](commonplace-assets/update-2.0.2/public/website-home-demo.webp), [current website Workouts mock](commonplace-assets/update-2.0.2/public/website-workouts-demo.webp).

The homepage now labels its main buttons `Download iOS app` and `Download Android app`. Apple's link uses the earlier product slug and redirects to the current listing under the same app ID. Android goes directly to the current package listing. Desktop still says coming soon. [Homepage](https://commonplace.so/), [Apple destination](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562), [Google destination](https://play.google.com/store/apps/details?id=com.rishi.commonplace).

### App Store and Google Play

Both listings now describe Commonplace as an ongoing organization system. Their copy ties one composer to connected pages, records, reminders and questions. The dated release notes carry the clearest new claim: Chat, Home and Library were redesigned around one ongoing conversation. The November Play listing had emphasized composer attachments, page layouts, proactive checking and the then-new Captures shortcut. [Current Google Play](https://play.google.com/store/apps/details?id=com.rishi.commonplace), [current App Store](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562), [November Play notes](commonplace-public.md#store-listing-and-release-notes).

Both stores now use `Commonplace: AI Organization`. A third-party archive of iOS 1.5.5 identifies the earlier name as `Commonplace: Life, Organized` and the subtitle as `Frictionless organization`. The name now spells out what does the organizing. [Archived iOS listing](https://appshunter.io/ios/app/commonplace-life-organized/id6791283562), [current App Store](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562).

The six screenshots follow the same order in both stores. The Android and iPhone frames differ. The examples and captions match across the galleries.

| Screenshot | What it depicts |
| --- | --- |
| 1. Home | Reading, habits and classes brought into one day view. |
| 2. Composer | A receipt linked to Nutrition and Expenses, a question about time for a run, and a dry-cleaning reminder. |
| 3. Library | Featured page tiles above a list of three Spaces. |
| 4. Trackers | A workout heatmap and a structured leg-day entry. |
| 5. Pages | A tutoring page with income, students and the next session. |
| 6. People | Personal records with birthdays and family details. |

The current galleries show the same Chat, Home and Library selector we saw on the phone. They show a populated demo account. The November research preserved website and in-app screens, so the evidence supports a visual comparison with the 1.5.4 app. The old Play and App Store galleries were not archived. [Play gallery](https://play.google.com/store/apps/details?id=com.rishi.commonplace), [App Store gallery](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562), [November Android Home](commonplace-assets/phone/02-home.png).

![Current Apple and Google Play marketing galleries compared in order](commonplace-assets/update-2.0.2/public/store-galleries.jpg)

The India listings showed 4.5 from 17 Google Play reviews, 100+ downloads, and 4.9 from seven App Store ratings. The November Play snapshot showed 4.8 from six reviews and the same download band. These small, dated counts give little evidence about adoption or quality. [Google Play India](https://play.google.com/store/apps/details?id=com.rishi.commonplace&gl=IN), [App Store India](https://apps.apple.com/in/app/commonplace-ai-organization/id6791283562).

### Instagram, pricing and data

- The 8 December Instagram announcement describes the chat people already use to send themselves notes, files, expenses and plans. The carousel depicts a schedule extracted from a PDF, a meal photo with estimated calories and macros, and a birthday with a recurring reminder and a gift suggestion. These are illustrations. The [November tests](commonplace-phone.md) confirmed PDF extraction for two classes while leaving calendar placement, the meal estimate and notification delivery open. The visible founder grid contained the four reels already reviewed in November. [December carousel](https://www.instagram.com/commonplace.so/p/DgswwgVn8kO/), [founder profile](https://www.instagram.com/rishi16x/), [November Instagram review](commonplace-official-instagram.md).
- The old Test meals page opened in 2.0.2 with its title and description and no nutrition entry visible. The December test used the November fixture's existing page. Fresh photo filing on 2.0.2 remains untested. [Test meals page](commonplace-assets/update-2.0.2/19-test-meals-empty.png).
- The US App Store lists a $9.99 monthly in-app purchase. The India listing shows ₹899 monthly. Google Play lists in-app purchases. The Android price and plan limits were not established. The website advertises iPhone and Android and marks desktop as coming soon. Apple lists compatibility with supported Apple Silicon Macs for the iPhone app. No standalone desktop release was found. [US App Store](https://apps.apple.com/us/app/commonplace-ai-organization/id6791283562), [India App Store](https://apps.apple.com/in/app/commonplace-ai-organization/id6791283562), [Commonplace homepage](https://commonplace.so/).
- The published privacy policy is dated 24 October. It describes hosted processing of submitted content, including access to beta processing logs for debugging. The release notes give no new information about these arrangements. Tesseract's processing and storage decisions remain a product distinction. [Commonplace privacy policy](https://commonplace.so/privacy/), [Tesseract AI architecture](../../adr/0008-ai-layer-architecture.md).

## How it compares with current Tesseract

| Need | Commonplace 2.0 direction | Tesseract at `b300e237` | Product implication |
| --- | --- | --- | --- |
| Put something away quickly | One conversation takes captures, questions and instructions. Commonplace can file short input into structured records, as the November tests established. | Capture Stream stores text as a Note or a recognized link as a Bookmark. It also accepts media and shared items. Main now has the Opus decode path for desktop transcription of WhatsApp-style voice notes. | Keep the original capture easy to find. Add a clear path to its resulting Object and filing state, where applicable. |
| Find out what changed | The Android History view identified an assistant's Amount edit and opened the resulting expense. The upgrade prompt offers conversational reversal of Library reorganization. | Notes now have desktop-backed version history, source labels and restoration on desktop and a connected phone. The conflict paths can preserve a phone copy. | Note version history covers Note text. A separate Sync explanation could show filing, Tags and other Objects changed by an operation. The Note restore interaction offers an existing pattern for preserving the previous state. |
| Get an answer from saved material | Commonplace markets questions from the same conversation. The November review observed answers and links of uneven quality. | Desktop hybrid Search ranks Objects. Phone keyword Search runs locally and semantic Search uses the desktop. Search results lead to Objects. | Prototype a read-only answer over retrieved Objects only if users need synthesis. Make each supporting passage open in its source and say when there is insufficient evidence. |
| Know what needs attention today | A reminder created for the current day showed a timed card on Home. The November baseline confirmed a dated ticket and a task, while its populated Home test remained pending. | Timeline groups captures by creation date. Task Objects have a due-date field and the desktop has a completion control. The code reviewed does not establish a full due-date editing or reminder workflow. | Start with a list of existing Tasks, using explicit dates when available. Give each row a direct source link and a completion control. Keep suggested actions optional. |
| Browse and edit longer material | Commonplace emphasizes generated pages and Spaces. | Tesseract has desktop Collections and Custom Canvases, Markdown editing and Note history. | The products overlap in organization. Desktop editing, spatial work and explicit restoration remain reasons to choose Tesseract. |

Tesseract references include [Capture Stream](../../../apps/mobile/src/app/%28tabs%29/index.tsx), [Opus decision](../../adr/0056-the-desktop-decodes-opus-with-libopus.md), [Note history decision and amendments](../../adr/0055-note-version-history-lives-on-the-desktop.md), [desktop Note History](../../../apps/desktop/src/components/NoteHistoryPanel.tsx), [phone copy handling](../../../apps/mobile/src/components/phone-copy-strip.tsx), [desktop Search](../../../apps/desktop/src-tauri/src/search/mod.rs), [phone Search](../../../apps/mobile/src/app/%28tabs%29/search.tsx), [shared Object schema](../../../packages/shared/src/schema.ts), and [Custom Canvas](../../../apps/desktop/src/screens/CustomCanvas.tsx).

## What to borrow

1. **Put the result next to the capture.** Show whether processing is queued, finished or failed. When an Object exists, give the user a direct link. For filing and Tag changes, let the user see what changed and which operation did it. Tesseract's Sync already reports counts, including how many Objects are waiting for embeddings. A useful extension would let the user open the Objects counted in each result. [Sync summary](../../../apps/desktop/src-tauri/src/sync/mod.rs), [capture history research](capture-history-reversal.md).
2. **Name the record being edited.** Commonplace's composer says `About Test expenses` when it has page context. If Tesseract adds contextual actions, name the Object next to the instruction. Show the exact proposed change and offer an approval step. A useful first example is one existing Note. Check that a recent edit survives and the source is still reachable.
3. **Put dated work where it can be acted on.** Try the existing Task model in a list with explicit dates and source links. Compare it with finding the same Tasks on a Canvas. Add a date editor before relying on due dates. Show overdue work under its own label so old dates do not read as upcoming ones. [Structured views research](structured-views.md).
4. **Make original wording retrievable.** Commonplace Search found the instruction, reply and parent page for one expense. Tesseract already searches captured text as Objects. If it adds assistant actions, searchable action details should open both the original input and the affected Object. Test generated answers separately with missing and conflicting facts, passage links and latency measurements. [Local answer and model research](laya-jev-answers-fit.md).
5. **Ask before reorganizing existing work.** Commonplace explains the change in the place people already type and offers a clear defer action. If Tesseract ever proposes a bulk filing change, show the affected Objects before approval. The operation should record what actually changed so a reversal can check for newer edits.

## Coverage limits

The Android walkthrough covered the three top tabs, sidebar routes, record and message search, a scoped edit and a same-day reminder. It used one existing test account. The iOS comparison uses the App Store's materials. Bulk reorganization was left pending user choice. Undo without an explicitly supplied value, later concurrent edits, cross-device behavior and notification delivery were not tested. The public demos establish what Commonplace markets. They give no measured rate for successful page building, calendar import or reminders.
