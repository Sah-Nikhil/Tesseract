# Structured views for Tesseract

Research note, 14 November 2026. This explains a possible product direction. It does not change an ADR or propose a committed implementation.

## The idea

A structured view presents the useful fields of an existing Object for a particular job. The Object remains the underlying record. A view can show the date, title and status of a Task without asking the user to open each Object in turn.

For example, a user writes `Renew the library card before 20 November`. A proposed flow might show the original sentence, suggest a Task and its date, and let the user correct both before saving. A later task list would show that Task under the chosen date. Opening it would show the source text and its other details. The proposed flow is not built or tested.

This is useful when information has a predictable shape and the user needs to compare or act on many records. A long Note remains appropriate for context that does not fit fields. The user should not have to choose a specialized view before capture.

## What Commonplace actually showed

- A text recipe became a page with ingredients and steps. A later instruction added an ingredient in the same session.
- A short expense became an amount and merchant. A later instruction changed both.
- A typed ticket became a detail page and appeared on a Timeline date. A simple two-class PDF produced matching extracted class details in the capture result.

These are isolated observations, not evidence that every generated field is correct or that a changed source updates every view. The [Commonplace phone record](commonplace-phone.md) contains the exact tests and screenshots. A receipt was read correctly once, but its filing card remained in progress at the check. Meal-image nutrition remained in progress. Long-term persistence, calendar recurrence and notification delivery remain unverified.

![A recipe shown as ingredients and steps](commonplace-assets/phone/57-recipe-page.png)

## What Tesseract already has

- The same Vault data appears in several existing views: Canvas, Folders, Timeline and Search. A Collection is a group of Objects, and the folder and canvas box are views of that Collection. See [domain definitions](../../../CONTEXT.md) and [README](../../../README.md).
- Object Types are a fixed code-defined set. A Task has status and an optional due date in the shared schema and database. A Contact has a few contact fields. A user-defined set of arbitrary fields is outside the current decision in [ADR-0004](../../adr/0004-fixed-object-type-enum.md). See [shared schema](../../../packages/shared/src/schema.ts) and [database schema](../../../apps/desktop/src-tauri/src/db/migrations/0001_init.sql).
- Desktop Custom Canvas can create a standalone Task Object and toggle its checkbox. A checklist inside a Note is different: its entries are part of the Note, not separate Objects. See [Custom Canvas](../../../apps/desktop/src/screens/CustomCanvas.tsx) and [TodoCard](../../../apps/desktop/src/components/TodoCard.tsx).
- Desktop Timeline groups Objects by **creation date**. It is a capture-history view, not a due-date agenda. See [Timeline](../../../apps/desktop/src/screens/Timeline.tsx). The phone also has a Timeline and local browsing, but a Task type appearing in the schema does not by itself establish a complete mobile task editor or due-date workflow. See [phone Timeline](../../../apps/mobile/src/app/%28tabs%29/timeline.tsx) and [phone object routing](../../../apps/mobile/src/lib/object-display.ts).
- The code exposes `dueDate` and pulls task extension data to the phone, but the inspected Task card changes status rather than setting a due date. A field in storage is not a finished end-to-end feature. See [task status command](../../../apps/desktop/src-tauri/src/commands/canvas.rs) and [mobile sync storage](../../../apps/mobile/src/db/queries.ts).

## Three examples

### A list of Tasks

A view could group Task Objects into `Today`, `Upcoming`, `No date` and `Done`. Each row could expose the title and a completion control, with a way to open the full Object. The user could set a due date manually. When the date is absent, the task stays under `No date` instead of receiving an invented date.

This uses the existing Task concept. It still needs a real date editor, queries and filtering by due date, consistent editing on each supported device, sync checks and clear behavior for past-due or deleted Tasks. A due date alone does not provide reminder delivery. Date-only values, time zones, and whether a time was supplied must be decided before promising alerts.

### A ticket with event details

A ticket view could show a title, venue, time, seat and the source image or PDF. It would answer `Where and when?` faster than opening a long capture. A user could correct an extracted seat or date and open the original ticket.

This is a different scope from the Task prototype. Tesseract's current fixed Object Types do not include an Event or Ticket. Source files may contain multiple tickets or an ambiguous time. Event storage, corrections and synchronization would need a design and an explicit domain decision; a date in an Object's creation timestamp is not an event time. Do not infer notification delivery from a visual card.

### A recipe view

A Note could display extracted ingredients and steps in a readable format, with the source link or image beside them. The user could correct `salt` to `sugar` without losing the original recipe.

The product decision is where the structured fields live and how changes relate to the original Note. If a user edits the Note body, the structured data can become stale. If the user edits a card, the app must define whether it changes the Note, the extracted fields or both. Commonplace's single in-session example does not resolve that design question.

## How much is a prototype?

The smallest useful first experiment is a **desktop Task list using existing Task Objects**, first with status and `No date` visible. Compare it with the existing Custom Canvas todo cards using a small set of real or fictional Tasks. Determine whether a single list helps a user find, open and complete work across Collections. This can be evaluated with sample data before adding AI extraction or alerts.

A second step may add manually entered due dates only after confirming a real need and deciding how the date is stored, edited and synced. An explicitly labeled `Upcoming` group must use the Task due date, not the Object creation date. A separate local, read-only extraction experiment could then propose a Task and date from a Note or transcript. The user should inspect the source and approve or correct the proposal before it becomes a real Task.

Success would mean users can find and complete the intended Task with fewer openings or searches, recognize missing dates, and see their edits in the underlying Object. Measure task-finding success and correction effort with the same examples in the current Canvas flow and the prototype. Do not call the prototype successful merely because it renders plausible cards.

## Boundaries to keep explicit

- **A view is not a new source of truth.** It should identify its Object and show where an inferred field came from. Updating a field must have a defined effect on the underlying record and other views.
- **Do not silently convert the user's capture.** A proposal can be wrong or ambiguous. Preserve the original and let the user approve the proposed target, date and text.
- **No invented links.** A ticket or recipe must link to the actual captured source. A navigable link alone does not prove that an extracted field is supported by it.
- **AI is optional for a view.** Manual Tasks and a dated list can be useful without extraction. They make a useful baseline for testing whether AI adds value.
- **This is not a generalized database.** Tables, user-defined fields, formulas, imports and arbitrary new types add separate storage, editing and sync decisions. ADR-0004 currently rejects user-defined Object Types.
- **A date is not a reminder.** Notifications, clock and time-zone rules, recurrence, and delivery while a device is offline are independent work. The Commonplace tests did not establish their reliability.

The exact scope and whether to build any of this remain product decisions. Tesseract's existing local inference, explicit Filing and user control should guide any experiment.
