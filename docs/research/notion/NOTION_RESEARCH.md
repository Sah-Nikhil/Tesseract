# Notion and Tesseract

Research dates: 15–16 November 2026. This is a research snapshot, not a product decision or an implementation plan.

## The conclusion

Notion is a direct alternative for personal notes, knowledge organization, research, and lightweight task tracking. It is a much broader product for shared documents, structured databases, and team operations. Tesseract is a closer fit for someone who wants to capture personal material quickly, keep it on their own devices, and let local models help organize it.

Notion is ahead in configurable databases, collaboration, sharing, templates, integrations, publishing, and platform reach. Tesseract's strongest differences are its local Vault, on-device processing, capture-first Inbox, user-controlled filing, and spatial Canvas. These are product differences, not proof that Tesseract is faster, more reliable, or more private in every configuration. Tesseract is pre-1.0, and its own records list unfinished device checks and known issues.

The most useful direction is not to reproduce Notion's entire workspace. Make personal knowledge easier to capture, inspect, retrieve, and act on. Borrow specific interaction patterns where they help that job.

## Evidence and limits

- Notion feature descriptions below come from its current public documentation and pricing pages. Reviews and firsthand accounts are identified separately. They are self-selected examples, not a representative user survey.
- A desktop browser visit inspected a signed-in disposable workspace, created a synthetic page, opened the slash menu, inserted an inline database, and inspected database menus. Screenshots were captured for the editor and slash menu. Browser screenshot frames failed during the database flow and on a later retry; subsequent observations came from page text and measurements. The retry opened a filter editor, sharing dialog, and page actions menu, but did not apply a filter or change sharing. Search, workspace settings, import, export, persistence, and the mobile app remain untested. The homepage screenshot is marketing material, not evidence that the live app behaves exactly as pictured.
- Tesseract comparisons use the current repository, including [README](../../../README.md), [domain vocabulary](../../../CONTEXT.md), [open work and test status](../../../WHATS_LEFT.md), and selected source files. Code presence does not establish that every device path works.
- Neither product was measured head to head for speed, search quality, accuracy, accessibility, or reliability. The source review is broad but cannot establish every screen, interaction, account tier, or integration.
- Prices, AI allowances, offline limits, and product offerings can change. Check current terms before making a purchase or basing a product promise on them.

## What people use Notion for

Notion combines documents with structured records. A database entry is also a page, so a task, client, article, or meeting can carry both fields and longer notes. The same database can appear in different views. [Database views and filters](https://www.notion.com/help/views-filters-and-sorts).

Common jobs visible in the documentation and user accounts include:

- Personal notes, study notes, research collections, reading lists, and reference material.
- Tasks, projects, deadlines, editorial calendars, and planning boards.
- Client lists, invoice tracking, case records, and lightweight customer management.
- Shared company wikis, meeting notes, onboarding material, and internal documentation.
- Public pages, forms, project updates, and small websites.
- Tracking collections of structured information, such as recipes, expenses, or content ideas.

These examples do not establish what most users do. One small-business owner describes using tables and boards for client work and invoices. A student describes organizing creator research, while finding database layout changes confusing. A startup contributor describes a shared wiki, product roadmap, and public job board. The startup account dates to 2020 and illustrates the job, not today's interface. [Small-business account](https://www.tomsguide.com/ai/i-use-notion-to-manage-my-invoices-as-a-small-business-owner-heres-how), [student account](https://www.reddit.com/r/Notion/comments/1vtrdgj/didnt_expect_notion_to_be_this_useful_for_research/), [startup account](https://www.reddit.com/r/Notion/comments/fcxi9r/how_we_use_notion_as_a_startup/).

Notion's [customer stories](https://www.notion.com/customers) show team knowledge and project workflows, but those examples are selected by the vendor. They are useful for identifying possible jobs, not for measuring the typical user's behavior.

## Product inventory

| Area | What Notion documents | Tesseract position | Assessment |
| --- | --- | --- | --- |
| Notes and editing | Pages contain blocks such as text, images, and embeds. Keyboard shortcuts operate on pages and blocks. [Editor shortcuts](https://www.notion.com/help/keyboard-shortcuts). | Rich-text and Markdown Notes, headings, lists, tables, images, drawings, and wikilinks. [Editor source](../../../apps/desktop/src/components/NoteEditor.tsx), [domain](../../../CONTEXT.md). | Comparable for ordinary notes. Block editing and specific formatting need hands-on comparison. |
| Structure | Nested pages and databases. Each database item opens as a page. Properties, filters, sorts, grouping, and multiple views support different workflows. [Database views](https://www.notion.com/help/views-filters-and-sorts). | Objects, fixed Object Types, Tags, Relationships, and Collections. Folders and the Canvas reflect Collections. | Different models. Notion is more configurable; Tesseract asks for less initial structure. |
| Tables and records | Database views include table, board, timeline, calendar, list, and gallery. Relations, rollups, and formulas support structured work. [Relations](https://www.notion.com/help/guides/using-relation-and-rollup-properties), [formulas](https://www.notion.com/help/formula-syntax). | Notes can contain tables; Task and Contact have some extra fields. Types are fixed in code. | Notion is ahead for user-defined schemas and calculations. A document table is not a database. |
| Tasks and projects | Task databases support status, owners, dates, views, subtasks, and dependencies, with availability varying by plan. [Pricing and capabilities](https://www.notion.com/pricing). | Task and Project Object Types exist. The current Timeline groups captures by time, not a complete event calendar. | Notion is ahead for configurable project workflows. Do not assume Tesseract has reminder delivery or a full task planner. |
| Canvas and spatial thinking | The reviewed documentation does not establish an equivalent infinite personal knowledge Canvas. Notion's boards are database views. | Infinite Inbox Canvas, Collection boxes, manual placement, and Custom Canvases. [Domain](../../../CONTEXT.md). | Tesseract has a distinct spatial workflow. Connector arrows and the ink overlay remain unbuilt. [Open work](../../../WHATS_LEFT.md). |
| Search and retrieval | Workspace and page search, plus AI search across supported connected sources. Access depends on permissions, connections, and plan. [Search](https://www.notion.com/help/search). | Desktop combines keyword and semantic search. Phone keyword search works locally; semantic search uses the desktop when available. Results can be filed as a Collection. [Search source](../../../apps/desktop/src-tauri/src/search/mod.rs), [README](../../../README.md). | Different strengths. Tesseract's local retrieval is distinctive; Notion searches a broader connected workspace. Quality was not benchmarked. |
| AI | Notion markets AI search, meeting notes, agents, and connected-app context. Limits and pricing vary. [Agents](https://www.notion.com/product/agents), [pricing](https://www.notion.com/pricing). | Local models provide titles, summaries, Tags, transcription, and organization. Insights propose changes for review; Sync is user initiated. | Tesseract is ahead for local processing and explicit control. Notion covers more assistant and automation jobs. Accuracy and latency are unmeasured. |
| Capture | Pages, files, web clipping, and mobile sharing. Clipper saves into a chosen page or database; website extraction varies. [Web clipper](https://www.notion.com/help/web-clipper). | Phone capture stream, voice, images, links, Android share intent, and an Inbox that does not require a destination. [README](../../../README.md), [share implementation](../../../apps/mobile/modules/share-intent/android/src/main/java/expo/modules/shareintent/ShareActivity.kt). | Tesseract's capture-first flow is a meaningful distinction. Input support and extraction quality need direct testing. |
| Offline and ownership | Desktop and mobile apps support downloaded pages. Subpages do not download automatically. Database download initially includes the first 50 rows of the first view. Browser offline is unsupported. [Offline guide](https://www.notion.com/help/use-pages-offline). | Vault and models are local. Phone capture queues while the desktop is unavailable; some operations depend on the desktop. | Tesseract offers a stronger local-first model. Notion is not online-only. Local ownership does not automatically establish encryption or backup recovery. |
| Collaboration and publishing | Sharing permissions, comments, history, published pages, and team administration. [Permissions](https://www.notion.com/help/sharing-and-permissions), [pricing](https://www.notion.com/pricing). | One user per Vault; shared workspaces and accounts are deliberately outside the product boundary. | Notion is ahead for shared work. This is a strategic difference, not an accidental omission. |
| Automation and integrations | Database triggers and actions, API connections, webhooks, and third-party integrations. Some automation features require paid plans. [Automations](https://www.notion.com/help/database-automations), [connections](https://www.notion.com/connections). | Local processing and Sync serve a narrower capture and filing workflow. No comparable general automation platform was established by this audit. | Notion is ahead for cross-app workflows. Assess narrow import and export needs before building a platform. |
| Platforms | Desktop and mobile apps; the separate Notion Calendar is available on web, Windows, Mac, iOS, and Android. [Calendar apps](https://www.notion.com/help/notion-calendar-apps). | Windows desktop, best-effort Apple Silicon macOS, Android. iOS is parked. [README](../../../README.md), [open work](../../../WHATS_LEFT.md). | Notion has broader reach. Users who require iOS or web access cannot assume Tesseract covers them. |
| History and recovery | Page version history is plan-dependent: seven days on Free, 30 on Plus, 90 on Business, and customizable on Enterprise. [History](https://www.notion.com/help/duplicate-delete-and-restore-content). | Trash retains deleted Objects for 15 days. Backup code exists; a full external-drive restore remains an open acceptance check. [Trash source](../../../apps/desktop/src-tauri/src/trash.rs), [open work](../../../WHATS_LEFT.md). | Different recovery tools. Trash is not version history, and a backup is not proven recoverable until restored. |
| Import and export | Imports include Markdown, Word, CSV, HTML, PDF, and supported apps. Exports include Markdown, HTML, individual PDF, and database CSV. [Import](https://www.notion.com/help/import-data-into-notion), [export](https://www.notion.com/help/export-your-content). | Obsidian import is one-time; repeating it creates duplicates. This review did not establish a Notion importer or a general lossless export. [Domain](../../../CONTEXT.md), [import source](../../../apps/desktop/src-tauri/src/obsidian/mod.rs). | Notion has broader documented paths. Exported files are not proof of a lossless round trip. |

### Important details behind the comparison

Notion's relations connect records across databases; rollups aggregate related values; formulas calculate from properties. A linked note or a Tag in Tesseract does not by itself provide those behaviors. Conversely, Notion's table, gallery, and board views should not be described as an infinite canvas without a direct test. [Relations and rollups](https://www.notion.com/help/guides/using-relation-and-rollup-properties).

Notion's database automations can react to triggers and perform actions. The documentation says one database automation cannot trigger another. Most creation and editing require a paid plan, with an exception for Slack notification automations on Free. [Automation help](https://www.notion.com/help/database-automations).

The [Notion Mail notice](https://www.notion.com/help/cant-log-into-notion-mail) scheduled the standalone Mail app to shut down on 22 September 2026. This research did not test the shutdown or establish whether other mail connections remain. Do not count historical Mail features as a current advantage without checking.

## What users praise and where they struggle

[G2's Notion review page](https://www.g2.com/products/notion/reviews), accessed 15 November 2026, displayed 4.6 out of 5 from 13,972 reviews. Its review summaries associate Notion with flexible workspace design and centralized information. They also mention a learning curve, setup time, interface confusion, and slow large workspaces. Ratings and counts change. Reviews are self-selected, and some may be incentivized.

Individual accounts add detail:

- A student described a class and deadline tracker that took about three hours to set up. The same person used Google Docs for scientific notes because formatting in Notion was difficult. The account dates to 2025. [Student discussion](https://www.reddit.com/r/UCDavis/comments/1k5km7g).
- A research student liked collecting creator information in one place but found database and layout changes confusing. [Account](https://www.reddit.com/r/Notion/comments/1vtrdgj/didnt_expect_notion_to_be_this_useful_for_research/).
- A freelancer described bringing clients, projects, invoices, revenue, and weekly planning together. The post does not independently validate the system or its financial calculations. [Account](https://www.reddit.com/r/Notion/comments/1uyuv2r/how_do_you_guys_manage_freelance_clients_in_notion/).
- A firm operator reported bugs, apparent missing or overwritten content, and unsatisfactory support. This is one unverified account, not evidence of a product-wide data-loss rate. [Account](https://www.reddit.com/r/Notion/comments/1smi8xa/worried_about_continuing_to_use_notion_for/).
- A 2025 discussion includes complaints about performance, setup, AI, and privacy. Some accounts predate Notion's offline launch. They cannot prove the current product lacks offline access. [Discussion](https://www.reddit.com/r/Notion/comments/1kyn5wl/this_is_for_people_frustrated_with_notion/).

The pattern worth testing is that flexible structure can consolidate work, but it can also make users responsible for designing and maintaining the system. That is an inference from these accounts, not a measured causal result. Tesseract can test a simpler promise: capture first, inspect the proposed organization, and correct it without building a workspace.

## Pricing, privacy, and trust

Notion's [pricing page](https://www.notion.com/pricing) listed Free, Plus, Business, and Enterprise tiers on the research date. Free includes a 5 MB file upload limit, seven-day page history, and a collaborative block limit when a workspace has two or more members. The page displayed Plus at $10 and Business at $20 per member per month; the retrieved evidence did not establish the selected billing cadence, so confirm actual checkout terms. AI trials, features, and credit allowances vary by plan and purchase arrangement.

Notion's AI pages describe different credit arrangements. The [agent page](https://www.notion.com/product/agents) describes workspace credits, while [AI credit management](https://www.notion.com/help/manage-your-ai-credits) describes member allowances and the [Custom Agent guide](https://www.notion.com/help/how-ai-credits-work-for-custom-agents) explains which credits an agent uses. Verify the specific workspace rather than relying on one headline price.

Tesseract's model processing and Vault are local by design. That can appeal to someone who does not want their notes sent to a hosted AI service. It comes with model downloads, hardware requirements, device pairing, backup responsibility, and some desktop-dependent phone operations. The optional local Wi-Fi fallback is unencrypted and disabled by default in new configurations. The repository also records unresolved security and device-check work. Do not equate local processing with a blanket guarantee of encryption or safety. [Open work and security](../../../WHATS_LEFT.md).

Notion's [Trust Center](https://trust.notion.com/documentation) describes encryption in transit and at rest and third-party audits. These are vendor representations; this review did not inspect the reports or assess a particular regulated use. The products place trust in different places: a hosted provider and account controls on one side, the user's devices and backups on the other.

## Design observations from the browser

### Homepage

![Notion public homepage, showing its main value proposition, navigation and product illustration](assets/notion-homepage.png)

The public homepage uses a short headline, one prominent action, a quieter secondary action, and a product illustration below. The illustration shows a compact sidebar and view tabs. It is marketing imagery, so it cannot prove the live interface's behavior.

For Tesseract, test whether the first-run screen explains the next action in one sentence and gives capture one clear entry point. A compact navigation region and view tabs may help users move between the same data in different forms. Check this against the existing desktop and phone layouts before changing them.

### Sign-in

![Notion sign-in page with a narrow centered form and clear input focus](assets/notion-login.png)

The login screen groups identity choices in a narrow form and makes the input focus visible. Tesseract does not need an account flow. The transferable detail is a clear focus state and a short sequence for any necessary first-run decision, such as choosing a Vault or pairing a phone.

### Editor and contextual insertion

The following screenshots show a synthetic page created in a disposable workspace on 16 November 2026. The sidebar was collapsed before capture. No screenshot was edited.

![Notion editor with a synthetic title and two text blocks](assets/notion-synthetic-editor.png)

The page places a centered writing column beneath a restrained action bar. The sidebar can collapse, leaving the content in focus. The attempted heading conversion did not succeed: the first text block retained a literal slash. The image therefore demonstrates the layout, not a successful heading interaction.

![Notion slash menu opened beside the text insertion point](assets/notion-slash-menu.png)

Typing `/` opened a scrollable command menu beside the cursor. It showed suggested and basic blocks, keyboard hints, and an Escape hint. Typing `table view` filtered the menu to a database option; Enter inserted an inline database. This interaction makes a large set of choices available without keeping them all on the page. For Tesseract, test a searchable insertion menu near the editor cursor, but first audit existing editor commands and keyboard access.

### Database menus

After insertion, page text exposed a Name column, Add property, and New page controls. The Add view menu offered Table, Board, Gallery, List, Chart, Dashboard, Timeline, Feed, Map, Calendar, Form, and New data source. The property menu offered text, number, select, status, date, checkbox, relation, rollup, formula, and other types. Database settings exposed layout, property visibility, filter, sort, group, and conditional color.

These are observed menu options, not proof that every option works or is available on every plan. Screenshot capture failed after the database was inserted. No database row, property, or additional view was created. This evidence supports Notion's breadth of configuration, but not a judgment about the usability or reliability of the completed flows.

On a retry, the Filter menu offered the Name property and an advanced filter. Selecting Name showed a `contains` operator. No value was entered, so filtering results were not tested. A useful Tesseract experiment would make the chosen field and operator explicit while keeping the current filter visible. Test whether people can understand and remove it after navigating away and back.

The Share dialog exposed separate Share and Publish tabs, an Invite control, a General access setting showing `Only people invited`, Advanced, and Copy link. No invitation, access change, or publication occurred. This separation is a useful cue for presenting access state clearly, but it does not establish how the full permission flow works. Collaboration remains outside Tesseract's current product boundary.

The page Actions menu exposed Version history, Updates & analytics, Appearance & layout, Duplicate, Move to, Lock page, Move to Trash, and More. None of those actions was completed. A page-level action menu can group secondary operations without crowding the editor. Before copying that pattern, check that high-frequency actions remain discoverable in Tesseract.

The retry resized the desktop browser to a 412 × 915 CSS-pixel viewport. Page measurements showed no body overflow, and Share, Actions, Add view, and Settings had nonzero bounding boxes. Screenshot frames were unavailable, so visual layout and touch behavior were not verified. This is not a mobile-app test.

The welcome page also exposed a collapsible, resizable sidebar with Search or ask, Home, Chat, Meetings, Library, Shared, and Private sections. The New page menu offered Page, Chat, AI Notetaker, and Database. A search attempt did not establish a usable search dialog. Workspace settings and the mobile app remain untested. The synthetic page remains in the disposable workspace.

## Ideas for Tesseract

These are hypotheses to test, not decisions to change the Vault model or add shared workspaces. Priorities reflect expected fit with Tesseract's personal capture workflow, not an engineering estimate.

| Priority | Idea and user value | First experiment and guardrails |
| --- | --- | --- |
| High | **A clearer first capture.** Give new users one obvious way to save a thought and explain where it lands. | Test a short first-run flow with a sample capture. Show how to find the Object later. Do not require a folder choice. |
| High | **Views that answer a task.** Offer a focused list for Tasks and dated Objects instead of requiring users to inspect every card. | Test a Task list over existing Objects. Distinguish due dates from capture dates. Do not imply reminders exist until delivery is implemented and tested. See [structured views research](../commonplace/structured-views.md). |
| High | **Explain filing and make correction easy.** A person should see why an Object appeared in a Collection and how to move or pin it. | Show the relevant Tag or filing reason and offer a direct correction. Test that the user's correction persists through Sync. |
| High | **A useful record detail.** Present an Object's content, Tags, Relationships, dates, and source together, with direct edit actions. | Prototype one detail panel with realistic long content and missing metadata. Avoid forcing every Object into a rigid schema. |
| High | **Safer migration and recovery.** A Notion-aware user needs a credible route in and a way out. | Research Notion's Markdown and CSV exports against Tesseract's supported import. Report unsupported links, properties, attachments, and duplicate behavior before importing. Verify restore with a real backup. |
| Medium | **Quick commands and keyboard navigation.** Shortcuts can make frequent operations discoverable and fast. | Inventory existing commands first. Test a searchable action menu for opening, moving, tagging, and creating Objects. Keep mouse and touch paths usable. |
| Medium | **Reusable starting points.** Templates can reduce setup for recurring notes without making users configure a database. | Try a few optional Note templates, such as meeting notes or reading notes. Preserve the original capture and make every field editable. |
| Medium | **Contextual views over one set of Objects.** The same data could appear as a list, Canvas, or grouped view. | Test switching views without copying Objects. Keep Collection membership and filtering distinct. Make the active filter visible. |
| Medium | **Source-linked answers.** Notion's search and AI suggest a retrieval job beyond a ranked list. | Prototype a local read-only answer with links to source Objects and an explicit missing-information response. Measure latency, source accuracy, and memory use. Do not silently edit notes. |
| Medium | **History for edits and automated changes.** A user may want to inspect and reverse a change, not only recover a deleted Object. | Start with a readable change record. Evaluate conflict-aware reversal separately, especially for edits made on another device. [Existing research](../commonplace/capture-history-reversal.md). |
| Explore | **Small structured fields.** Dates, status, or amounts may help recurring personal jobs. | Choose one use case and test retrieval and correction. Preserve the source Object. Avoid promising arbitrary relations, formulas, or a universal database until users need them. |
| Explore | **A deliberate sharing path.** Some users need to send a note or a static collection. | Research export or a shareable file first. Collaboration and cloud accounts conflict with the current single-user boundary and need a separate product decision. |

Do not infer that every idea is absent from Tesseract. Before planning work, inventory the existing UI and check the relevant decisions. In particular, Tesseract already has Tags, Relationships, rich notes, multiple views, and Android sharing; the question is where a specific task remains difficult.

## Answers to the product questions

### Is Notion a competitor or alternative?

Yes, for personal notes, organizing information, research, and some task tracking. It also competes for the time and attention of someone deciding where to keep their knowledge. It is not an equivalent replacement for every spatial Canvas or local-first workflow. For collaborative company knowledge and configurable databases, Notion is currently the stronger fit.

### Would someone who knows Notion but does not use it want Tesseract?

Some would. The clearest candidates are people who found workspace setup burdensome, want offline capture and local processing, prefer spatial organization, or need an Android voice-first capture stream. Awareness of Notion alone does not establish a reason to switch or adopt either product. Test this with people who rejected Notion and ask what stopped them, then observe whether Tesseract solves that specific problem.

### Would a Notion user switch to Tesseract?

Some personal-note users may try it if local ownership, automatic filing, or Canvas work matters more than Notion's databases and sharing. A user whose work depends on collaboration, formulas, relations, integrations, published pages, iOS, or web access has substantial reasons to stay. Migration fidelity, backup confidence, and Tesseract's pre-1.0 reliability are practical barriers. The products may also coexist: capture personal material in Tesseract and keep shared work in Notion.

### What must be true for that interest to become adoption?

1. Capture must work quickly on the user's actual devices, including offline and interrupted cases.
2. Filing and search must produce useful results on the user's own material, with easy correction when they do not.
3. Backup and restore must be understandable and tested. Import must disclose what it cannot preserve.
4. Users must understand the desktop dependency, platform support, storage needs, and privacy tradeoffs before committing their notes.
5. The team must observe these outcomes with real users. The present research supplies hypotheses, not conversion evidence.

## Next validation

- Continue the authenticated walkthrough when screenshot capture works. Test database rows, properties and applied filters, search, history, the full sharing flow, settings, import, export, and representative empty and error states. Inspect mobile separately. Capture screenshots beside the relevant findings.
- Exercise a common personal workflow in both apps with the same fictional material: capture a web page, voice memo, research note, and task; find and correct each item later. Record steps and failures, not unsupported speed claims.
- Interview Notion non-users and personal users about their actual jobs, reasons for adoption or rejection, switching costs, and privacy expectations.
- Test Notion export against a disposable Tesseract Vault and document preservation of pages, attachments, relations, and metadata. Do not use personal data for the test.
- Update this report when hands-on evidence is available. Record the app version, plan, date, and any interactions that could not be reached.
