# Commonplace public research

Research date: 13 November 2026. This file records website and store claims, not independent confirmation that the installed app delivers them. Screenshots are marketing pages, not evidence of observed app behavior.

## Position and target audience

Commonplace describes itself as an intelligent home for personal information. Its central promise is to let people add messy information as it arrives, then have the system decide where it belongs and maintain its connections. It targets personal life, studies, independent work and small businesses. Its Notion comparison explicitly says Notion is better suited to a shared company wiki, collaborative documents and team permissions. Commonplace says people can use both. [Home](https://commonplace.so/) | [Notion comparison](https://commonplace.so/notion-alternative/)

The founder's [philosophy page](https://commonplace.so/philosophy/) argues that information should move freely across a system and be represented in whatever form is useful. A calendar, recipe card, expense database and medical history are examples. Proactive suggestions are presented as another representation of the same information. This is the founder's product thesis, not evidence that each example already works.

![Commonplace homepage marketing](source-assets/public/home.png)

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

![Website illustration of a connected update](source-assets/public/connected-update.png)

![Website section on proactive home](source-assets/public/proactive-home.png)

## Design cues and product ideas

These are interpretation and proposed directions, not claims about Tesseract's current implementation.

- **One front door.** Put capture, action and questions in one composer. Make the current intent clear so users know whether they are creating information or asking for an answer.
- **Represent information by its job.** A schedule, expense tracker and recipe can share underlying information while each gets a readable view. Test the usefulness of a few specific views before building a universal renderer.
- **Show the effects of an instruction.** The site's tutoring example shows three changes side by side. In a real product, show affected records, success or failure for each, and a way to inspect or reverse changes.
- **Make home actionable.** Present the relevant time, person, amount or unresolved question with the action. Keep the item linked to its source so completing it changes the underlying record.
- **Use familiar examples in positioning.** The website uses one recurring tutoring scenario to explain capture, organization, updating and follow-up. This helps readers understand the full loop without learning abstract product terms.
- **Separate life areas without trapping context.** Spaces can reduce clutter while allowing cross-space questions. Make the scope of search, answers and actions visible.
- **Use light visual hierarchy.** The website combines a restrained blue and warm background, generous spacing, simple type and phone mockups. The Notion page uses concrete before-and-after content rather than dense feature lists. These are marketing design observations, not app usability findings.

![Notion alternative landing page](source-assets/public/notion-alternative.png)

![Company comparison table](source-assets/public/notion-comparison.png)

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

## Instagram and coverage limits

The official website links to [@rishi16x](https://instagram.com/rishi16x/). The profile navigation timed out and returned a blank page. Google indexed short snippets attributed to the account, but the videos were not playable or independently reviewed. Indexed search snippets can be incomplete, stale or associated with reposts, so they establish messaging themes only:

- An April 27, 2026 result says existing notes apps do not work and points to a waitlist. Google displayed 15K+ likes at the time of research. That count is not an independently verified engagement metric.
- An October 23 result describes dumping information into Commonplace and having it organized.
- An October 28 result presents the product as a self-organizing system.
- An October 29 result compares the intended organization to Notion and the effort to texting yourself.

These are paraphrases of [indexed Google results](https://www.google.com/search?q=%22rishi16x%22+commonplace+app), not transcripts or observations of reel content. The repeated messages are consistent with the site's positioning: low-friction capture, automatic organization and a contrast with manual tools. No specific video screen, interaction, claim of working functionality or founder statement beyond those snippets was verified. The profile screenshot is omitted because it was blank.

The public materials use a constructed tutoring example and do not establish that every illustrated screen, automation or integration is implemented. The installed-app review must separate observed behavior, failed tests and untested cases.
