# Tesseract and Commonplace

Research date: 13 November 2026.

Tesseract already implements much of Commonplace's capture-and-organize premise. Its strongest distinction is the control it gives the owner of a local Vault. Commonplace's public pitch goes further into answering questions, maintaining structured records and prompting useful actions. That is the clearest product direction to study. It is not evidence that Commonplace reliably delivers every example on its website.

## What this comparison establishes

This review inspected Tesseract's current source, `README.md`, `CONTEXT.md`, `WHATS_LEFT.md` and relevant decisions. "Implemented" means there is code for the behavior. It does not mean this review ran the app or checked every device path. The repository itself records substantial gaps in device verification.

Commonplace evidence comes from [the public research record](commonplace-public.md). Its website, store listing and privacy policy describe the provider's claims. No Commonplace app interaction was tested for this comparison. Direct page fetches failed during this pass, so the recorded public research supplies those descriptions. The separate phone review should establish which claims survive use.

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

## What the phone review must resolve

- Does Commonplace save each input type, and does its processing finish?
- Are calendars, charts and people pages editable views of structured records, or generated presentation?
- Does the tutoring-style instruction update every intended record without changing unrelated data?
- Can the user inspect, correct or reverse each change?
- Do answers cite the right source and admit missing information?
- What works offline, and what happens after reconnecting?
- Do follow-ups arrive at useful times, with controls for dismissal and repetition?

Until those checks exist, the defensible comparison is Tesseract's inspected implementation against Commonplace's published promise. Tesseract's immediate opportunity is a clearer and more reliable path from capture to useful retrieval. Broader personal-assistant behavior should follow evidence of a need and an explicit decision about local inference and user control.
