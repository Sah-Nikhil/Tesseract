# Tesseract and Commonplace

Research date: 13 November 2026.

> **Scope.** The review combines public material with tests of Commonplace Android 1.5.4 and a review of Tesseract source. Several input types and long-term behaviors remain untested. The [phone record](commonplace-phone.md) describes the tests and their limits.


Tesseract already implements much of Commonplace's capture-and-organize premise. Its strongest distinction is the control it gives the owner of a local Vault. Commonplace's public pitch goes further into answering questions, maintaining structured records and prompting useful actions. That is the clearest product direction to study. It is not evidence that Commonplace reliably delivers every example on its website.

## What this comparison establishes

This review inspected Tesseract's current source, `README.md`, `CONTEXT.md`, `WHATS_LEFT.md` and relevant decisions. "Implemented" means there is code for the behavior. It does not mean this review ran the app or checked every device path. The repository itself records substantial gaps in device verification.

Commonplace evidence includes the public research below and an Android 1.5.4 session using a throwaway account. The phone record separates completed tests from screenshots reconstructed from an earlier session. Public claims and a single successful example do not establish reliability across inputs. Tesseract comparisons are based on inspected source and project records, not a head-to-head timing or quality benchmark.

## What worked in the phone tests

These examples were tested on 13–14 November 2026. The inputs were fictional. Results were checked during the same session, not after an app restart or on another device. The [full phone record](commonplace-phone.md) includes input text, actions, screenshots and gaps.

| Reel claim or workflow | What happened in the app | Comparison and potential value |
|---|---|---|
| Text becomes an expense | The exact reel example, `just spent 10 dollars at mcd`, produced a $10 McD expense. A later instruction changed it to Maple Cafe and $12; the other grocery expense stayed at $24. [Initial result](commonplace-assets/phone/71-reel-expense.png), [corrected list](commonplace-assets/phone/73-expense-corrected.png). | Tesseract captures text as a Note or Bookmark. A local structured expense view would make amounts easier to find and sum. It would require explicit decisions about amounts, dates, currencies, duplicate detection and corrections. A later two-entry same-currency chat sum was correct; a chart and mixed currencies were not tested. |
| A recipe becomes structured information | A text description produced a Lemon rice page with three ingredients and three steps. An instruction on that page added chopped parsley while keeping the steps visible. [Created page](commonplace-assets/phone/57-recipe-page.png), [edited page](commonplace-assets/phone/58-recipe-edited.png). | Tesseract supports rich notes but this source review did not establish equivalent recipe extraction and contextual field updates. The useful idea is an editable view linked to its original capture. Test whether users need a dedicated recipe type before adding one. |
| Ask a question about saved information | A chat answer listed the four current recipe ingredients. Its `1 linked record` opened an empty sheet. A separate question about an exam correctly said its time was not saved; its linked Studies page opened. [Recipe answer](commonplace-assets/phone/59-chat-answer.png), [empty citation](commonplace-assets/phone/60-chat-citation.png), [exam answer](commonplace-assets/phone/74-chat-missing-time.png), [working link](commonplace-assets/phone/75-chat-link-studies.png). | Tesseract's reviewed Search returns ranked Objects rather than a generated answer. Read-only answers grounded in linked Objects could reduce the work of assembling facts. The empty citation shows why source links and missing-information behavior need testing. Local model latency and memory also need measurement. |
| A spoken request becomes a reminder | The user reported recording `Remind me to water the garden on Tuesday.` The displayed chat text matched exactly, and a `Water the garden` reminder appeared under Personal for Tuesday, 17 November. [Chat](commonplace-assets/phone/85-voice-result.png), [reminder](commonplace-assets/phone/90-voice-reminder-detail.png). | Tesseract records and transcribes voice locally, but the reviewed implementation does not establish equivalent automatic conversion of spoken requests to scheduled reminders. The opportunity is to propose a dated task linked to its transcript, with an explicit correction step. The recording and transcription process were not independently observed, and notification delivery remains untested. |
| A receipt photo is read | A fictional receipt image was attached through the photo picker. A chat response extracted the merchant, date, two items, subtotal, tax and $7.70 total matching the image. Its filing card still showed `Filing` when captured. [Response](commonplace-assets/phone/83-receipt-response.png). | Tesseract can capture images and generate local descriptions, but the inspected source does not establish equivalent structured receipt extraction. Extracting visible fields with the source image attached could reduce manual entry. Test correction, ambiguous receipts and storage before relying on it. Final filing and expense placement were not verified. |
| A PDF becomes a schedule | A synthetic PDF contained two one-time classes with dates, times and rooms. After upload and an instruction to add them, the capture displayed both classes with matching details. [Filing result](commonplace-assets/phone/80-timetable-result.png). | Tesseract accepts PDFs, but its reviewed code does not establish conversion of a timetable into events. A reviewable extraction into dated records could save manual entry. The test did not independently verify calendar placement, recurrence, updates or notifications. |
| A ticket appears on a timeline | A typed movie-ticket description produced a ticket record with venue, date, time and seat. The matching entry appeared on the selected timeline date and opened the ticket. [Filed ticket](commonplace-assets/phone/61-ticket-filed.png), [timeline](commonplace-assets/phone/77-ticket-timeline.png). | Tesseract's Timeline organizes captured Objects by date; it is not an event calendar. A dated event view with a source link could help users act on saved material. A later synthetic ticket image produced matching extracted details; future resurfacing and reminders were not established. |
| A study reminder is connected to its page | An exam and review request produced an exam page and a dated review item. The capture said the reminder was in-app only because phone notifications were unavailable. [Filed result](commonplace-assets/phone/65-study-filed.png), [page](commonplace-assets/phone/66-study-page.png). | Tesseract has Task Objects and Insights, but this does not establish an equivalent event-and-reminder flow. A future dated-task view could extend existing data if dates, corrections and alert delivery are specified. Delivery, proactive study suggestions and future resurfacing were not tested. |
| A plain thought is findable | A sentence submitted from Library was filed under Personal as a Bit. Global Search found its original text. [Filed Bit](commonplace-assets/phone/69-thought-filed.png), [search](commonplace-assets/phone/76-thought-search.png). | This overlaps with Tesseract's capture and keyword search. Compare correction effort and retrieval quality with a larger, identical test set before claiming either is better. |

Commonplace also let the tester reschedule and complete a task, pin a page to Home or Library, rename a page, archive a page, switch theme, change transcription language and toggle calendar source visibility. These are session observations, not guarantees about notifications, restart persistence or synchronization.

![A text expense becomes a record](commonplace-assets/phone/71-reel-expense.png)

![A contextual instruction adds an ingredient](commonplace-assets/phone/58-recipe-edited.png)

![A recipe answer with a linked-record control](commonplace-assets/phone/59-chat-answer.png)

### Additional reel-claim tests, 14 November

A fictional ticket image produced the printed title, venue, date, time, seat and price in a response, followed by a card saying the image and details were saved without a reminder. A generated meal image remained in Filing when last inspected; no nutrition result was observed. A two-entry test expense page showed USD 12 and USD 8, and a contextual question returned USD 20 with a linked-record sheet identifying the page. A fictional weekly event displayed `Weekly on Mon`, while its capture described three dates; later occurrences and the end date were not independently checked. A contextual instruction changed an existing garden reminder from 17 to 18 November in its detail view. The [phone record](commonplace-phone.md) contains exact prompts, screenshots and limitations. These examples do not establish reliability, chart totals, mixed-currency handling, notification delivery, or restart persistence.

### Reel claims still unverified

- Meal-photo nutrition results and voice-to-person filing remain unverified. A synthetic ticket image produced matching details in a response and a later filing card; the saved image was not independently reopened. One user-reported voice recording displayed matching text and a dated reminder; the recording process was not observed. One receipt image produced matching fields, but final filing was not checked. A simple two-class PDF produced matching extracted results; independent calendar placement and more complex schedules remain untested.
- Expense-chart totals, mixed-currency handling, independent later occurrences of recurring events, automatic free-time suggestions, and time-sensitive resurfacing remain unverified.
- Notification delivery, cross-device behavior, app-restart persistence, offline capture and recovery, operating-system sharing, and failed-upload retry.

Later sessions uploaded the timetable PDF and selected the synthetic receipt in the Android photo picker. The receipt response matched the fixture, but filing was still in progress. A later user-spoken sample displayed matching text and produced a dated reminder; the recording and transcription process itself was not observed. The future reminder date had not arrived during the session. None of those gaps is evidence that the feature fails.

### Design cues grounded in the app

- Show a capture's processing state and link to the created page or record. The capture detail reports what was created, giving the user a place to inspect the result.
- Keep an action composer on a relevant page. The recipe example allowed a natural-language edit in context, and the changed ingredient appeared in the page.
- Put key facts on a structured detail view. The ticket exposed venue, time and seat, then appeared on the calendar date.
- Explain missing information in answers. The exam response stated that no time had been saved. Make the source link reliable: the recipe citation did not open useful content in this test.
- Use an explicit warning for destructive actions. Commonplace's capture deletion dialog described possible effects on created and changed pages. Its rollback behavior was not independently verified.

## Comparable capabilities

| Need | Commonplace's published claim | Tesseract's implementation | Assessment |
|---|---|---|---|
| Capture without deciding where to file | Text, voice, photos, links, documents and sharing enter through one composer. | The phone's Capture Stream creates Notes, Bookmarks, Images and Voice Memos. Its Attach action and share intake use a shared capture path. | There is substantial overlap in input methods. The same-looking composer does not establish the same intent handling. |
| Organize captured information | Inputs become pages, databases and calendars that update with new information. | Button-triggered Sync assigns Objects to Collections and discovers new groups. User Filing and Pinning constrain later runs. | Both reduce manual filing. Their output and authority differ. |
| Find information again | The composer answers questions using personal context. | Desktop Search combines keyword and semantic ranking. The phone offers local keyword search and desktop-backed semantic search, with explicit fallback messages. | Retrieval is implemented. A generated answer with citations is a separate capability. |
| Show useful relationships | Connected pages and records share context. | Objects have typed Relationships. Wikilinks and approved Insights create links. | Tesseract has explicit links. They do not imply automatic updates across related records. |
| Use several views | The site illustrates calendars, recipe cards, expense charts and related-page layouts. | Canvas, Folders, Timeline and Search display the same Objects. Custom Canvases support deliberate arrangements. | Tesseract has multiple views of information. A Timeline of captured Objects is not a schedule calendar. |
| Notice something useful | Home shows follow-ups, upcoming events and suggested actions. | Desktop Insights proposes duplicates, Relationships and duplicate Tags. Users approve or dismiss them. | Both present suggestions. Tesseract's current feed primarily improves the Vault rather than managing appointments or payments. |

Commonplace sources: [homepage](https://commonplace.so/), [Notion comparison](https://commonplace.so/notion-alternative/) and [Google Play listing](https://play.google.com/store/apps/details?id=com.rishi.commonplace).

Tesseract evidence: [`InputBar.tsx`](../../../apps/mobile/src/components/stream/InputBar.tsx), [`Capture Stream`](../../../apps/mobile/src/app/%28tabs%29/index.tsx), [`share-drain.ts`](../../../apps/mobile/src/lib/share-drain.ts), [`sync/mod.rs`](../../../apps/desktop/src-tauri/src/sync/mod.rs), [`search/mod.rs`](../../../apps/desktop/src-tauri/src/search/mod.rs), [`phone Search`](../../../apps/mobile/src/app/%28tabs%29/search.tsx), [`schema.ts`](../../../packages/shared/src/schema.ts), [`insights/scan.rs`](../../../apps/desktop/src-tauri/src/insights/scan.rs) and [`App.tsx`](../../../apps/desktop/src/App.tsx).

## Tesseract's strengths

- **Local inference is a concrete difference.** Desktop model processes bind to loopback. The phone has its own transcription and generation code. Commonplace's privacy policy describes service-provider processing and beta debugging logs that its small team can inspect. This makes Tesseract a stronger fit for someone who wants personal material processed on their own hardware. It does not establish encryption at rest or make every network path secure. See [`models_host/supervisor.rs`](../../../apps/desktop/src-tauri/src/models_host/supervisor.rs), [`ai/transcription.ts`](../../../apps/mobile/src/ai/transcription.ts), [`ai/modelManager.ts`](../../../apps/mobile/src/ai/modelManager.ts) and [Commonplace's privacy policy](https://commonplace.so/privacy/).
- **Corrections have defined consequences.** Filing protects an Object's Primary Collection. Pinning excludes it from Sync. Insights can propose a change but needs approval to apply it. These are inspectable rules, useful when automatic grouping makes a mistake. Commonplace's public examples do not establish equivalent correction or rollback guarantees. See [`sync/mod.rs`](../../../apps/desktop/src-tauri/src/sync/mod.rs), [`insights/actions.rs`](../../../apps/desktop/src-tauri/src/insights/actions.rs) and [ADR-0024](../../adr/0024-filing-is-not-pinning.md).
- **The desktop supports spatial work.** Custom Canvases, a rich-text editor and drawing Objects cover work that a chat composer cannot explain on its own. Commonplace's website says desktop is coming soon. That establishes a platform difference in the published offering, not that its phone app lacks rich editing. See [`CustomCanvas.tsx`](../../../apps/desktop/src/screens/CustomCanvas.tsx), [`NoteEditor.tsx`](../../../apps/desktop/src/components/NoteEditor.tsx), [`DrawingEditor.tsx`](../../../apps/desktop/src/screens/DrawingEditor.tsx) and the [Commonplace homepage](https://commonplace.so/).
- **Existing material has an entry path.** Obsidian import handles Notes, folder-to-Collection placement, Tags, wikilinks and images. Trash retains Objects for 15 days and supports restore. Those are useful foundations for moving real work into Tesseract. They should be demonstrated, including failures. See [`obsidian/mod.rs`](../../../apps/desktop/src-tauri/src/obsidian/mod.rs) and [`trash.rs`](../../../apps/desktop/src-tauri/src/trash.rs). The public Commonplace research does not establish import parity either way.

## Where Commonplace's pitch exposes weaknesses

### Filing is easier to explain than usefulness

Tesseract's promise ends at a well-organized Vault. Commonplace follows a tutoring example through capture, payments, schedules and follow-up. Its story answers what the person can do next. Tesseract could show a similarly complete workflow using capabilities it already has: capture a voice idea, review the transcript, find related Notes, then arrange a Custom Canvas. This is a positioning opportunity even if Commonplace's advertised automations fail testing. [Commonplace's Notion comparison](https://commonplace.so/notion-alternative/), [`README.md`](../../../README.md).

### A chat-shaped capture box does not answer questions

Tesseract's phone text handler creates a Bookmark when it recognizes a link and otherwise creates a Note. Search returns ranked Objects. A user who enters "When can I fit in the gym?" should not expect schedule reasoning from those paths. The absence of generated synthesis is deliberate in the current search architecture. Adding answers would need a product decision, source citations and measured local-model performance. See [`Capture Stream`](../../../apps/mobile/src/app/%28tabs%29/index.tsx), [`search/mod.rs`](../../../apps/desktop/src-tauri/src/search/mod.rs) and [ADR-0008](../../adr/0008-ai-layer-architecture.md). Commonplace advertises that broader behavior on its [homepage](https://commonplace.so/).

### The Object model does not yet establish a personal database builder

Tesseract defines Task and Contact fields and implements a task checkbox. That is not evidence of a calendar, expense ledger or instruction that updates several records together. The current schema has a fixed set of Object Types. New types require a decision. An event also has different dates from an Object's creation time. Commonplace's illustrations are useful prompts for investigating these needs, not specifications to copy. See [`schema.ts`](../../../packages/shared/src/schema.ts), [`0001_init.sql`](../../../apps/desktop/src-tauri/src/db/migrations/0001_init.sql), [`TodoCard.tsx`](../../../apps/desktop/src/components/TodoCard.tsx), [`CONTEXT.md`](../../../CONTEXT.md) and the [Commonplace homepage](https://commonplace.so/).

### Existing AI quality needs attention before more automation

`WHATS_LEFT.md` records unrelated tags, summaries that need tighter grounding and device checks still outstanding. The code confirms that tag candidate text prefers `ai_summary`, while the summary prompt requires a summary even for thin input. This creates a route for a weak generated summary to influence later tags. Adding record updates would make a similar error more costly. The recorded tag measurements are historical tests on particular Vault samples, not a current benchmark against Commonplace. See [`WHATS_LEFT.md`](../../../WHATS_LEFT.md), [`ai/prompts.rs`](../../../apps/desktop/src-tauri/src/ai/prompts.rs) and `TAG_CANDIDATE_BODY` in [`sync/mod.rs`](../../../apps/desktop/src-tauri/src/sync/mod.rs).

### Local control imposes setup and availability costs

Models need storage and sufficient memory. Semantic search on the phone depends on the desktop. The current code still supports an optional unencrypted local-Wi-Fi fallback, disabled by default for new configurations. The repository also has pending hardware checks. These costs belong in an honest comparison with a hosted service. Neither the public website nor this source review establishes which product is faster or more reliable. See [`ai/modelManager.ts`](../../../apps/mobile/src/ai/modelManager.ts), [`phone Search`](../../../apps/mobile/src/app/%28tabs%29/search.tsx), [`vault.rs`](../../../apps/desktop/src-tauri/src/vault.rs) and [`WHATS_LEFT.md`](../../../WHATS_LEFT.md).

## Ideas worth taking further

These are product ideas for Tesseract, not a commitment to copy Commonplace or change an existing decision.

1. **A contextual edit with a reviewable diff.** The recipe ingredient, expense and reminder changed after instructions made on their respective pages. Test whether Tesseract can propose a change to the open Object, show the exact before and after, and apply it only on approval. Keep the capture and resulting change linked so the user can correct mistakes.
2. **A record of what a capture changed.** Commonplace's capture detail links created records and its deletion dialog describes restoring changed pages. The observed dialog had zero affected pages; the rollback itself has not been verified. Tesseract could show which Objects and fields a Sync or approved suggestion changed, why, and whether a reversal can preserve later edits. Start with a read-only explanation of Sync filing and Tag changes. Investigate a narrow, conflict-checked inverse separately. The [capture history research](capture-history-reversal.md) covers later edits, offline devices, Purge and attachments.
3. **Task-oriented views over the same Objects.** A recipe, ticket and expense became distinct views in Commonplace. This warrants a small research prototype: pick one recurring use case, define its fields and source link, then test whether people retrieve and correct it more easily than in a Note. A universal database builder is not necessary to answer that question. The [structured views note](structured-views.md) recommends testing a desktop Task list first and explains why due-date editing remains separate work.
4. **A useful daily view.** Dated reminders and ticket timeline placement worked in isolated examples. A home view showing current and upcoming events, source context and direct actions could reduce the work of finding relevant Objects. The promotional gym tracker, active class, payment follow-up and automatic resurfacing were not established in the phone test. The scenario and a disposable rollback capture were still processing on a later check; the cause and eventual outcome are unknown. Evaluate this as a product hypothesis, and test timing, dismissal, edits and delivery before relying on it.

The [phone record](commonplace-phone.md#home-scenario-and-rollback-attempt-14-november-2026) records the exact populated-home and rollback attempts. The test requests and suggested ideas have different evidential status: a useful design does not imply Commonplace's advertised behavior was observed.

## Idea recorded: a daily view

The user wants this idea retained for consideration. It is a research note, not an approved feature or implementation plan.

A daily view could show dated Tasks and events that need attention now or soon, with a direct link to each source Object. A card could show the relevant date, time and action, such as opening the Object or completing a Task. The view should distinguish an actual event date from an Object's capture date. Tesseract's current Timeline groups captured Objects; it is not evidence of a working event calendar or reminder-delivery system.

A first version would need an agreed source for dates, behavior for missing times and time zones, and clear rules for completion and changes. Notification delivery and AI-suggested actions are separate decisions. Commonplace's illustrated proactive cards and delivery were not verified in our test.

## Source-linked answers and Laya/Jev

Source-linked answers are a promising addition to Tesseract. Start with its existing local hybrid Search and generative model. Show the passages used for an answer and let the user open each Object. An answer should say when the retrieved sources do not contain enough information. A valid source link alone does not prove that the passage supports the answer.

Laya and Jev choose among predefined options. They do not generate a written answer or create trustworthy citations. Laya could eventually score whether a retrieved passage is relevant or select a relationship type, but it has not been evaluated on this task. Jev is hosted; sending Vault content to it conflicts with Tesseract's current local-processing decisions.

Before adding another model, measure retrieval recall, answer correctness, unsupported claims, citation accuracy and latency using a small labeled set. Then compare any Laya step against that baseline. See the [Laya and Jev assessment](laya-jev-answers-fit.md) for the model limits, source paths and experiment design.

## Prioritized opportunities

These are recommendations for discussion. They do not change the accepted architecture or authorize implementation.

1. **Finish the capture-to-retrieval loop on real devices.** Check capture, offline persistence, transfer, enrichment, search and correction with the same small set of realistic inputs. Include a short Note, an ambiguous Note, a link with a comment, a photo and a long Voice Memo. Prioritize the existing grounding and tag-quality work. Measure whether each original input remains findable and whether user corrections survive another Sync. This protects Tesseract's main promise before expanding it.
2. **Show what processing changed.** Build on `SyncSummary`, Background work and existing status components. Let the user inspect which Objects were filed, which remain loose and which await processing. The useful lesson from Commonplace's multi-record illustration is visible consequences. Any proposed undo must match the operations the implementation can reverse. See [`sync/mod.rs`](../../../apps/desktop/src-tauri/src/sync/mod.rs), [`BackgroundWorkPanel.tsx`](../../../apps/desktop/src/components/BackgroundWorkPanel.tsx) and [`DeviceSyncPill.tsx`](../../../apps/desktop/src/components/DeviceSyncPill.tsx).
3. **Explain one complete user workflow.** Use actual Tesseract screens and a repeatable example. Show the input, its Collection, a successful later search and a correction. Measure whether a new user can explain Sync, Filing and Pinning after the demo. Keep the website's promises within what that demo proves.
4. **Test a useful phone review screen.** The repository records a desktop Insights feed and an API but no phone feed. Start with existing pending Insights and unresolved processing failures. Link every entry to its Object and provide an explicit action. Assess whether this helps users return to captured material before adding inferred reminders. See [`WHATS_LEFT.md`](../../../WHATS_LEFT.md), [`Insights.tsx`](../../../apps/desktop/src/screens/Insights.tsx) and [`api/client.ts`](../../../apps/mobile/src/api/client.ts).
5. **Prototype one structured view after choosing a real need.** A due-task list is closer to the existing model than a universal database builder. Confirm that users need it, then specify editing, timezone rules, synchronization and source links. Do not infer reliable due dates from prose without review. An expense workflow would need additional decisions about amounts, currencies, corrections and duplicate records.
6. **Evaluate contextual answers separately.** A small read-only experiment could answer questions over retrieved Objects with links to the evidence. Test missing information, conflicting Notes, unsupported claims and an unavailable desktop. Measure latency and memory on the target hardware. Keep this behind an explicit architectural decision because current Search intentionally avoids generative synthesis.

## Design cues to borrow carefully

- Show the saved result next to the capture that created it. Tesseract already has live Object bubbles. A clear path from a bubble to its Collection or processing state can teach the system without a tutorial.
- Use concrete facts on suggestion cards. Name the affected Objects and the proposed change. Avoid a generic "AI insight" heading that hides the reason to act.
- Preserve one capture destination. Commonplace's Spaces suggest useful scoping, but Tesseract's Inbox deliberately avoids a filing choice at capture time. Explore filters or Collection access before adding another hierarchy.
- Borrow readable spacing and restrained emphasis from the marketing pages. Keep Tesseract's existing color tokens and fonts. A screenshot cannot establish hit-target size, keyboard behavior, accessibility or dark-mode quality. Those need rendered checks. See [`tokens.ts`](../../../packages/shared/src/tokens.ts) and [`CLAUDE.md`](../../../CLAUDE.md).
- If questions or instructions enter the composer later, make the mode explicit. Saving a thought and changing several records have different consequences. Commonplace's unified composer is a useful hypothesis to test, not proof that hidden intent detection is the right interaction.

## Further tests needed

- Does Commonplace save each input type, and does its processing finish?
- Are calendars, charts and people pages editable views of structured records, or generated presentation?
- Does the tutoring-style instruction update every intended record without changing unrelated data?
- Can the user inspect, correct or reverse each change?
- Do answers cite the right source and admit missing information?
- What works offline, and what happens after reconnecting?
- Do follow-ups arrive at useful times, with controls for dismissal and repetition?

The phone session confirmed several text workflows above. The remaining checks would establish whether those results persist, generalize, and work with the other input types. Broader personal-assistant behavior in Tesseract needs a decision about local inference and user control.

One follow-up stopped when the phone appeared active. After the user confirmed it was idle, the tests continued. The [phone record](commonplace-phone.md#interrupted-follow-up) documents both attempts.

---

## Public research record

Research date: 13 November 2026. This file records website and store claims, not independent confirmation that the installed app delivers them. Screenshots are marketing pages, not evidence of observed app behavior.

## Position and target audience

Commonplace describes itself as an intelligent home for personal information. Its central promise is to let people add messy information as it arrives, then have the system decide where it belongs and maintain its connections. It targets personal life, studies, independent work and small businesses. Its Notion comparison explicitly says Notion is better suited to a shared company wiki, collaborative documents and team permissions. Commonplace says people can use both. [Home](https://commonplace.so/) | [Notion comparison](https://commonplace.so/notion-alternative/)

The founder's [philosophy page](https://commonplace.so/philosophy/) argues that information should move freely across a system and be represented in whatever form is useful. A calendar, recipe card, expense database and medical history are examples. Proactive suggestions are presented as another representation of the same information. This is the founder's product thesis, not evidence that each example already works.

![Commonplace homepage marketing](commonplace-assets/public/home.png)

## What the company claims

| Area | Published claim | Test in the installed app |
|---|---|---|
| Capture | One composer accepts text, voice, photos, links, documents and the system share action. It handles saving, instructions and questions. | Try each input and distinguish an attachment from successful processing. Check permissions, failure states and cancel/retry. |
| Organization | It creates pages, databases and calendars from inputs, then updates them as new information arrives. | Record exactly what objects appear, whether edits propagate and what happens on conflicting inputs. |
| Spaces | Separate areas such as Personal, University and Tutoring keep information grouped while retaining connections across them. | Check creation, moving content, cross-space retrieval and access rules. |
| Rich representations | Examples include illustrated recipe cards, expense charts and totals, schedule calendars, checklists and people pages. | Verify what is generated, editable, selectable and backed by real data. |
| Contextual answers | The same composer answers questions using personal context. A marketing example identifies a feasible gym window around classes and tutoring, with references. | Check citations, omissions, conflicting times, uncertainty and how a user opens the supporting content. |
| Proactive home | Home combines current and upcoming events, reminders, suggestions and unresolved follow-ups. | Test timing, controls, dismiss/snooze actions, notifications and duplicate handling. |
| Cross-record updates | One message about a student's payment and class time is illustrated updating the student profile, payment record and schedule together. | Create linked records, make a multi-part update, inspect every affected object, and try undo and correction. |
| Interactive home items | The website says marking a bill paid logs an expense, and answering a payment question updates records. | Test actions end to end and verify the underlying state. |

Sources: [homepage](https://commonplace.so/), [Notion comparison](https://commonplace.so/notion-alternative/), [Google Play](https://play.google.com/store/apps/details?id=com.rishi.commonplace). The illustrations are demonstrations of intended behavior. They are not a verified test.

![Website illustration of a connected update](commonplace-assets/public/connected-update.png)

![Website section on proactive home](commonplace-assets/public/proactive-home.png)

## Design cues and product ideas

These are interpretation and proposed directions, not claims about Tesseract's current implementation.

- **One front door.** Put capture, action and questions in one composer. Make the current intent clear so users know whether they are creating information or asking for an answer.
- **Represent information by its job.** A schedule, expense tracker and recipe can share underlying information while each gets a readable view. Test the usefulness of a few specific views before building a universal renderer.
- **Show the effects of an instruction.** The site's tutoring example shows three changes side by side. In a real product, show affected records, success or failure for each, and a way to inspect or reverse changes.
- **Make home actionable.** Present the relevant time, person, amount or unresolved question with the action. Keep the item linked to its source so completing it changes the underlying record.
- **Use familiar examples in positioning.** The website uses one recurring tutoring scenario to explain capture, organization, updating and follow-up. This helps readers understand the full loop without learning abstract product terms.
- **Separate life areas without trapping context.** Spaces can reduce clutter while allowing cross-space questions. Make the scope of search, answers and actions visible.
- **Use light visual hierarchy.** The website combines a restrained blue and warm background, generous spacing, simple type and phone mockups. The Notion page uses concrete before-and-after content rather than dense feature lists. These are marketing design observations, not app usability findings.

![Notion alternative landing page](commonplace-assets/public/notion-alternative.png)

![Company comparison table](commonplace-assets/public/notion-comparison.png)

## Store listing and release notes

The [Google Play listing](https://play.google.com/store/apps/details?id=com.rishi.commonplace), viewed on 13 November 2026, displayed 100+ downloads, 4.8 stars from 6 reviews, in-app purchases, and an update dated 11 November 2026. This is a small sample and should not be used to infer overall adoption or satisfaction.

The listing's release notes claim:

- Photos and files can be pasted into the composer or added from the keyboard.
- Related pages can appear as a list, tiles or a rail.
- Commonplace can check back on things on its own.
- Captures open from the home header.
- Chart headings, offline error messages, dark mode and sharing received polish.

The website advertises iPhone and Android apps and says desktop is coming soon. Availability and pricing should be checked in the user's region. No pricing amount was established during this research.

## Privacy and trust

The [privacy policy](https://commonplace.so/privacy/), last updated 24 October 2026, says the service is in beta. During beta, the small team can see submitted content in processing logs for debugging and improvements. Users can request account exclusion by email. The policy says those logs are deleted when no longer needed and no later than the end of beta, and that content is not used to train AI models.

The policy says account and content are stored in Singapore, while providers including AI, analytics and email mostly process information in the United States. AI providers receive inputs and related existing content. The policy describes individual deletion and account deletion, with a seven-day account restoration window. The Google Play data-safety form says no data is shared with third parties; read that alongside the policy's description of service providers acting as processors. These are provider statements, not an independent security audit.

## Founder reels and coverage limits

On 13 November 2026, a signed-out browser played four public reels from [@rishi16x](https://www.instagram.com/rishi16x/). An earlier blank page and timeout were browser failures, not proof that Instagram blocked playback. The retry dismissed a sign-up prompt and accessed the videos.

| Reel | Date | What the review observed |
|---|---|---|
| [Original pitch](https://www.instagram.com/rishi16x/reel/DXpP_vDiLlm/) | 27 April | Sampled frames show the founder describing notes, messages to oneself and an earlier concept called Remember. A later founder comment says Remember became Commonplace. |
| [One-box pitch](https://www.instagram.com/rishi16x/reel/DdGsT2_pXBX/) | 10 September | The caption describes a single input for different kinds of personal information. Sampled frames mostly show the founder speaking to camera. |
| [Organization pitch](https://www.instagram.com/rishi16x/reel/DfDgMlSSTPt/) | 28 October | The caption promotes organization through one message box. Small app screens appear in the video, but they are too small to assess behavior. |
| [Interface montage](https://www.instagram.com/rishi16x/reel/DfEwDHQIYbE/) | 29 October | Sampled frames show notes, recipes, an expense example, a meal photo with a nutrition instruction, ticket details and a home screen with suggestions. |

The montage is useful design evidence. It presents one composer beside several types of structured information. The video does not prove that the installed app parsed, saved or updated those records.

A later review captured the full 65-second reel audio and used local transcription to identify spoken claims. Its transcript was not independently verified word for word. The [timestamped claim audit](commonplace-reel-claims.md) maps the spoken and visual claims to specific tests. The earlier [reel review](commonplace-reels.md) records the first access attempt and its limitations.

The public materials use a constructed tutoring example and do not establish that every illustrated screen, automation or integration is implemented. The phone review must separate observed behavior, failed tests and untested cases.

## Official Instagram account

A signed-in review of [@commonplace.so](https://www.instagram.com/commonplace.so/) covered four posts, 25 carousel slides and a 14.5-second video. The posts show a single composer for text, photos, voice and links, alongside a categorized library, linked trip records, and prompts for a ticket or a free study window. These are promotional mockups, not evidence that each flow works.

The most useful design cues are visible in the [September 12 carousel](commonplace-assets/instagram/official-2026-09-12-contact-03.jpg) and [October 1 carousel](commonplace-assets/instagram/official-2026-10-01-contact-02.jpg):

- Put recognizable destinations beside the composer so a user can see where information will go.
- Show a change to a page and its related records together. The trip mockup links people and expenses, but does not demonstrate propagation or undo.
- Give suggestions a specific time, reason and action. The free-time card illustrates this; the session did not verify proactive timing.
- Show an input, its interpreted fields and its saved result in one sequence. The ads mostly cut directly to prepared screens, leaving that transition unclear.

The [official-account audit](commonplace-official-instagram.md) links each dated post and its slide evidence. It compares the claims with the narrower phone tests.
