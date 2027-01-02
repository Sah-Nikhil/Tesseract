# Alfie, Tesseract's assistant

**Goal.** Say or type what you want once, and have it done, visibly and reversibly. "Say it. It's done."

**Status (2026-12-28):** design draft. Nothing is built or approved to build. § Decisions needed lists what only
the user can settle. Phase and ADR numbers are given when a slice starts, because several branches hold numbers
that are not on `main`.
**Comes after:** the phone's new layout, Thoughts, and a basic Chat (`v0.45-mobile-sections.md`, on the branch
`t3/mobile-three-section-navigation`).
**Evidence:** four reports in the gitignored `tmp/alfie/` (`platform-feasibility.md`, `speech-to-action.md`,
`prior-art.md`, `repo-fit.md`) and an independent review of this plan (`plan-review.md`), whose 15 findings are worked in.
They come from documentation and from reading the code. Nothing was run on a phone.

## What Alfie is

Alfie turns the user's own words into a small number of known actions. Tesseract already keeps what the user
captures; Alfie does something about it.

Four promises shape everything below:

1. **It never says "done" before it is.** A card says exactly what has happened: saved, scheduled, waiting, failed.
2. **Everything it does is listed, and what can be undone has Undo.**
3. **Only the user's own words start an action:** what they type in Tesseract, record in Tesseract, or say to Chat.
   Anything shared in, imported or quoted is material to read, never an instruction, and that includes a voice note
   someone else sent.
4. **Nothing reaches another person without a tap.**

It is not a general agent. There is no open-ended loop in which a model picks its own next step. Each kind of
request has a fixed recipe written in code, and rules or a model only choose the recipe and point at the words that
fill it.

## What it is like to use

| The user says or types | What happens |
|---|---|
| "Kal shaam 5 baje dentist ko call karna" (on Mon 28 Dec) | A reminder for **Tue 29 Dec, 5:00 pm** appears on Home at once, with Undo. A notification comes at that time, with the app closed. |
| "Remind me to call the dentist at 5" | The reminder is saved without a time and asks **5 am or 5 pm?** |
| "Renew my passport" | A to-do with no date. |
| "Finish the slides this week" | Stays on Home until it is done. |
| "Leg day done" | The routine moves on. Next: chest. |
| "Set up a meeting with Jane tomorrow" | A card: *Meeting with Jane Doe, Tue 29 Dec, 3:00 to 3:30 pm. You're free then; Jane's calendar isn't checked.* After **Create**, the event exists and an invite is ready to send. |
| "I'll send Rahul the deck by Friday" | A card offers to track it as a promise to Rahul. |
| "Rahul ko 500 dene hain" | A card: *You owe Rahul ₹500.* Saved after a tap, because the direction is easy to mishear. |
| "Every weekday at 7, wake me up" | A card with the rule spelled out. It runs only after it is turned on. |
| "What did Jane say about the budget?" | A question, so Chat answers it from the Vault. No action. |
| "Kal Rahul ko paise diye the" | Something that already happened. Kept as a Thought. |

### Where Alfie appears

- **Home** is where its results live, inside the settled day order: that day's reminders and to-dos, with the next step
  of each routine. A request the user made that still lacks a detail stays there until it is answered or dismissed.
  Alfie's guesses don't go on Home; they stay on the memo or Thought they came from.
- **Right after a request**, a small receipt shows what was understood, with Undo and **View day**, because a reminder for
  tomorrow isn't on today's page.
- **The + button** is the main way in: Thought or Voice. No separate Alfie mode. A Thought or memo made there can
  contain a request.
- **Chat** is where to ask or change something in words ("move the dentist to Thursday"). Its cards are the same
  cards Home shows.
- **Notifications** carry Done and Snooze.
- **History**, reached from Settings and from any card, lists what Alfie did, when, from which words, with Undo.
- **On the desktop:** the same list, history and people. The desktop shows its own notification while it runs.

### The card

Every action is one card, whatever made it:

```
Call the dentist                         [Undo]
Tue 29 Dec, 5:00 pm · reminder scheduled
"kal shaam 5 baje dentist ko call karna"
```

It shows the full date and time, the user's own words, and one state per step (a meeting has three: event, link,
invite):

| State | Meaning |
|---|---|
| Needs you | A detail is missing or a tap is required. The question is on the card. |
| Saved | Stored in the Vault, with no notification to come. |
| Scheduled | The phone that will notify has confirmed it holds the current time. Until then: *Saved, waiting for your phone.* |
| Waiting | For a connection, a permission, or the other device. It says which. |
| Ready to send | A draft was opened in another app. Alfie can't know whether it was sent, and doesn't claim to. |
| Failed | It says why and offers Try again. |
| Not sure | The app was interrupted half-way. Alfie checks before trying again, so nothing happens twice. |

## What it may do without asking

| Level | When | What happens |
|---|---|---|
| **Asked** | The user's words clearly request something that stays in the Vault or on the phone and can be undone: a reminder, a to-do, marking something done | Done at once, with Undo |
| **Standing rule** | The user approved a rule once, with its limits on the card: an alarm every weekday at 7, "move my own blocks around meetings", an alarm that may shift between 6:30 and 8:30 | Done within those limits, with Undo and a history line. A change to the rule needs a new tap. Rules can be paused in one place |
| **Offered** | Alfie is guessing: a promise it heard in a memo, a fact about a person, anything the model rather than the rules worked out | A card. Nothing changes until a tap |
| **Always a tap** | A calendar event, a one-off wake-up alarm, a money entry, turning on a rule, anything that goes to another person, deleting | A card with the exact effect, every time |

This is decision 1. It builds on what is already settled: clear requests become reminders by themselves, with Undo.

## How words become actions

1. **Capture.** The Thought or memo is saved first, always. If everything after this fails, the words are kept. Where
   it came from is saved with it: typed here, recorded here, said to Chat, or brought in. Only the first three may go on
   to step 2, and the check is repeated just before anything is carried out. Today a shared-in voice note is stored exactly like
   a recorded memo, so this mark is new work, not something to look up.
2. **Rules.** A parser written for this app reads English, Hindi and Hinglish requests, dates and times. It needs no
   AI model and works offline.
3. **The model, only if the rules can't settle it.** The same model file as Chat, so there is still one model for
   the job. It returns a recipe name and quotes the user's words for each blank. It never supplies a value of its own.
4. **Checks in code.** The quotes must really occur in the text. Code turns them into dates, amounts and people, and
   refuses contradictions, past times and unclear matches.
5. **The card**, or one question about the one thing that is missing.

Rules the parser keeps:

- "Kal" and "parso" point both ways in time. The verb decides; if it doesn't, Alfie asks.
- A bare "5 baje" gets a question. "Shaam 5 baje" doesn't.
- "Next week" is a week, not an invented Monday alarm.
- Dates count from when the words were said, not from when they were processed.
- "Don't", "mat" and "nahi" stop an action. A negative is never dropped silently.
- Two requests in one memo become two cards. A long memo is not turned into a pile of tasks: whatever Alfie finds in
  it is offered, not done.

**Estimated wait**, for a six-second voice request transcribed on the user's phone with nothing else queued: about 1
second to the card by the rules, 4 to 7 with the model already loaded, 6 to 14 with a cold model. These are estimates from the
phone lab's speech timings and another phone's published model speed.

A request recorded after a long memo waits for that memo, because the queue keeps capture order (ADR-0041; putting short
memos first was offered and declined). The card shows what it is waiting for, with **Do this first**. Typing never waits.

**Why the model only offers.** In a published test of the same base model with other tools, it called a tool for 23 of 50
made-up Hinglish requests that none of the tools could serve. Until the phone's own test says otherwise, its answers wait for a tap.
If it fails that test, the rules and the manual buttons stay and nothing else is lost.

## The features

### Reminders and to-dos

One thing with four timings: no date, a day, a day and time, or a week. Overdue items get their own heading, so an old
date never looks upcoming. Done and Snooze work from the notification.

An ordinary reminder is a notification. A wake-up alarm is a real alarm that Alfie owns, because Android gives no
dependable way to change or remove an alarm made in the phone's Clock app.

**When it can't notify, it says so.** Notifications turned off, a muted channel or a missing exact-time permission each show
their own fix on the card and in Settings, with a test notification. The reminder is kept either way. Alfie never promises
sound: the phone's own settings decide that. If the phone was off at the time, the reminder shows as overdue on Home
rather than arriving late in a burst.

### Routines that wait for you

A routine is an ordered list of steps, such as Legs → Chest → Back → Rest, repeated for ever. Think of it as numbered
turns: turn 1 is Legs, turn 2 is Chest, and so on. Alfie stores what happened on each turn. **Next is always the first turn
with nothing recorded**, so nothing has to be moved when a day is missed.

- **A missed day changes nothing.** If Tuesday's chest day is missed, Home says on Wednesday: *Chest. Yesterday was
  missed; it's still next.* A day counts as missed only if the routine was planned for it.
- **Only Done or Skip fills a turn.** Time passing never does. Skip doesn't count towards "three times a week".
- **Rest is the exception:** a full day with no workout uses it up, or the user goes ahead with the next step anyway.
- **Ticking the same turn on two devices counts once.** If one says Done and the other Skip, Done wins.
- **"I did something else"** is recorded, and the turn stays open. **Continue from here** skips up to a step the user picks.
- **Pause** stops days counting as missed or as rest.
- **Changing the steps** applies from the next turn on. If the step that was next is gone, Alfie asks where to start.
- **Undo** reopens that one turn, so it is next again, and leaves later turns alone.
- A routine can say how often and when: "three times a week, evenings".

None of the apps checked was shown to combine an ordered queue with a calendar that moves around it.

### The evening review

One optional notification at a time the user picks. It lists what was done and what wasn't. Each open item gets
**Tomorrow**, **This week** or **Drop**, or everything moves with one tap. Skipping the review loses nothing.

### Calendar and meetings

**Reading and writing the calendars already on the phone needs no new sign-in**, only a permission prompt. A Google
Meet link does need a Google sign-in and a connection.

The meeting recipe:

1. Find Jane among the phone's contacts. If two match, ask which. Without contact access, type or pick the recipient.
2. Take the day from the words. The length and the hours to search come from two settings (30 minutes, 10 to 6).
3. Find a gap in the calendars the user has chosen, leaving buffers. Only the user's side is checked, and the card says so.
   Without calendar access, Alfie keeps the request but never calls a time free. The phone's copy can be out of date when
   offline, so the card shows when it was last read.
4. Show the card, with other free times one tap away.
5. On **Create**, check the gap again and create the event with nobody invited, so no email goes out by surprise.
6. Add the link: Meet if signed in, online and supported by that calendar; otherwise Jitsi or no link. If the link fails, the event
   stays and only the link is tried again.
7. Open WhatsApp, SMS or email with the invite written. The user presses send.

If the app is cut off between steps, it first looks for the event it was making, by an id chosen beforehand. If it can't
tell, the card says **Not sure** and asks the user to look.

**Google sign-in in real use.** While the Google project is in *Testing*, a calendar sign-in expires every seven days. A
published project is outside that rule, but until Google reviews it, users see a warning and it is capped at 100 new users
for good. **To check with a real sign-in** before slice 4 is built. A wider release needs Google's review.
A public Jitsi room needs its host to sign in on Jitsi's side to start it.

*Later:* send the other person three free times to choose from.

### The self-planning calendar

Built last of the large parts, once reminders, routines and the calendar have been trusted for a while.

- **Alfie only moves its own blocks.** Never a real event, and never a block the user has moved by hand: moving one
  locks it.
- **Ordinary code, no AI.** Fixed events first, then locked blocks, then tasks by deadline and priority, then
  routines within their allowed hours, then flexible habits.
- **It starts as a proposal**: "Here's a plan for today", accepted as a whole or by item. Moving blocks by itself is a
  standing rule the user can turn on.
- **Every move has a reason**: *Moved to 7 pm because the review ran over.* If something doesn't fit, it says so
  instead of dropping it.
- Travel time is a fixed buffer the user sets, for events with an address. Real travel times would need a maps service.
- **Alfie's blocks stay inside Tesseract** unless the user asks for them in the real calendar (§ Decisions, left for later).
- **The alarm that follows the first meeting** moves only between an earliest and latest time the user approved, and not
  after a cut-off. If the calendar can't be read, the last alarm stands.

### People and promises

From the user's own Diktafone app, whose matching and birthday code can be reused.

- A person is a Contact with a page: what was said about them, with the memo it came from; open promises both ways;
  birthday; when they last came up.
- Facts found in a memo are offered on that memo, all together, not one by one.
- A promise is a to-do with a person on it. "I'll send the deck by Friday" is the user's; "Rahul will send the invoice"
  is Rahul's.
- Before a meeting: a small card with open promises and the last few facts, easy to dismiss.
- A nudge to keep in touch only where the user asked for one. No scores.

### Money

- **Who owes whom**, by voice, comes first. It needs no special permission.
- **Splitting a bill:** photograph it, check the items, say who had what. Tax and tip follow each person's share, and
  the shares must add up to the total before anything is saved.
- **Asking for the money:** Alfie writes a message with the amount and the user's UPI ID. **It can't include a working
  "pay me" button.** The published rules tell payment apps to refuse links that start a person-to-person payment, and
  person-to-person collect requests ended on 1 October 2025. A QR code made by the user's own payment app may be possible;
  its rules need checking first. A debt stays open until the user marks it paid.
- **Expenses** come from what the user shares in: a receipt photo, a pasted or shared bank message, a statement file.
  Reading bank SMS automatically is decision 4.
- Bills and renewals become reminders.

### Automations

"When this happens, if that is true, do this", shown as three plain lines before it is turned on. Android decides
how dependable each trigger is, so the card says that too, along with when the rule last ran or why it didn't:

| Trigger | With the app closed |
|---|---|
| A time | Set with the phone's alarm system; as dependable as a reminder |
| Connecting to a chosen Bluetooth device | Can wake Tesseract, which then checks the device is still connected |
| Arriving at or leaving a place | Usually 2 to 3 minutes late, sometimes more, and can be missed. Needs "allow all the time" location |
| Joining a chosen Wi-Fi network | Can wake Tesseract, but the network's name may be hidden; then the rule doesn't run. Leaving it isn't offered |
| While charging | Checked now and then, so a short charge can be missed. The moment of plugging in can't be caught |
| Battery at a set percentage; wired headphones | Only while Tesseract is running. Not offered at first |

A phone maker's battery saver can delay any of these, and force-stopping the app stops them all until it is opened.

Actions: notify, start an alarm, add a to-do, turn Alfie's own Do Not Disturb rule on or off, prepare a message. A
message for 9 pm becomes a notification at 9 pm with the draft one tap away. SMS could be sent unattended, but that is
another restricted permission, so it is left out too.

### Capture

- **Widget and quick-settings tile:** one tap to record. No wake word: Android reserves dependable always-on listening
  for privileged apps.
- **Screenshots:** shared in or picked first. Watching every new screenshot needs access to all photos, so it is a
  separate switch, off by default.
- **WhatsApp "message yourself" export:** imported once as Thoughts, off the Inbox, with links kept as Bookmarks.
  Nothing in it can start an action.
- **Timetable, business card, whiteboard:** a photo becomes an offered set of events, a Contact or a Note. The desktop
  reads pictures today and the phone can't, so these wait for the desktop unless the phone gains a reader.
- **Read later:** a to-do that points at a Bookmark, placed in a free slot once the self-planning calendar exists.

## What changed from the first feature list

| First idea | Now | Why |
|---|---|---|
| Short voice requests answered before long memos | Capture order, with **Do this first** | Already decided (ADR-0041) |
| UPI link with the amount filled in | A message with the amount and UPI ID | UPI rules |
| Send a WhatsApp message at 9 pm | A draft ready at 9 pm | No supported way for a personal account |
| Bank SMS become expenses by themselves | Shared in first; automatic is decision 4 | Asking to read SMS can get the APK blocked in India |
| Google sign-in for the calendar | Only for Meet links | The phone's own calendar is enough |
| Block distracting apps in focus time | Do Not Disturb, plus a nudge | Blocking needs accessibility access, which Google restricts and India's install checks flag |
| "Hey Alfie" | A tap on the widget or tile | Not available to ordinary apps |
| "Saved you 2 h 10 m" | A weekly count: reminders done, promises kept, meetings set up | Alfie can count those; it can't measure time saved |
| Triggers on battery level and wired headphones | Left out at first | They don't wake a closed app |

## How it fits Tesseract

The full reasoning, with file references, is in `tmp/alfie/repo-fit.md`.

**No new Object Types.** Reminders, to-dos and promises are **Tasks**; people are **Contacts**. The rest is
bookkeeping in its own tables.

| Where | What | When |
|---|---|---|
| Captures | Where the words came from, the moment and time zone, and which installation owns the request | Slice 1 |
| `object_ext_task`, new columns | `timing`, `due_day`, `due_minute`, `snoozed_until`, `done_at`, `origin_id`; later `repeat_rule`, `person_id`, `promise`. A local day and minute, so "5 pm" stays 5 pm when travelling. `due_date` stays unused | Slice 1 |
| `actions` | The history: the words, what changed (before and after), state, level, which device does it, the id of an outside event | Slice 1 |
| `object_ext_contact`, new columns | `birthday`, `known_from`, `closeness` | Slice 5 |
| Routines and turns, automations, money, facts about people | A table each, with its own rules (one outcome per turn; amounts in whole paise) | With its slice |

Each table arrives with the slice that uses it. The review rejected one catch-all table shipped up front: an
older version can't check, and might damage, records whose rules don't exist yet.

- **Sync protocol.** An older desktop would silently drop the new Task fields, so `SYNC_PROTOCOL` goes up when Tasks first
  sync, and again only when a later slice could lose data (ADR-0059).
- **Changes merge by group.** Text, type, time and done-ness each carry their own version. Otherwise completing a Task on
  the desktop while the phone moves it to 6 pm would lose one of the two. A done Task stays done, and stays quiet, until
  reopened.
- **Every notification is checked when it fires** and when it is tapped: is this still the same Vault, the same time, and
  not done? Every change to a Task, a background sync included, updates or cancels its notification.
- **One owner per action.** The phone that captured the words is the one that acts on them, once, when the first complete
  transcript arrives, whether the phone or the desktop made it. If the time has already passed by then, it asks. Editing the
  words later offers a change; it never acts again. After a reinstall nothing old is replayed: unfinished actions are offered
  again.
- **Undo** puts back what it changed, unless that has been edited since; then it says so.
- **Changing Vault or purging.** History, pending actions and notifications belong to one Vault. Disconnecting to another
  cancels and clears them, and carries over only the unsent captures the user chose to keep. Purging something also blanks
  its words and values in the history on both devices, and a late sync can't bring them back.
- **Outside effects** are recorded with their id before the call and checked before any retry.
- **Code:** action types, parser, date and routine rules in `packages/shared/src/alfie/`, once, in TypeScript. Carrying
  actions out in `apps/mobile/src/alfie/`. Alarms and triggers in one native module behind an interface that can answer
  "not supported". Tables, routes and history in `src-tauri/src/alfie/`.
- **iOS later:** alarms, calendar, drafts, widget and capture have an equivalent. Most triggers don't; they would be
  set up by hand in Apple's Shortcuts. Keep automations separate from the rest.

**Words for `CONTEXT.md`:** Action, Reminder (a Task with a time), Routine, Promise, Automation. The screen is called
People; the type stays Contact. Alfie never "syncs", "files" or "organises", because those words are taken.

**ADRs to write:** what Alfie may do, its history and Undo; Task timing, its place off the Inbox and protocol 2; one owner
per action; Google sign-in; background triggers. **To amend:** 0001, 0003, 0008, 0009, 0014, 0027, 0037, and 0041 for
background triggers only.

## Build order

| # | Slice | Size | Needs | Worth using because |
|---|---|---|---|---|
| 1 | **A reminder that comes back.** Typed first, then the desktop, then voice (below) | L, in three parts | Layout, Chat, Thoughts | It replaces messaging yourself |
| 2 | **Routines and the evening review** | M | 1 | The missed-workout case, with no permissions |
| 3 | **Alfie in Chat.** The model offers cards for harder wording; change things by asking | M | 1, Chat, a passed model test | Fewer "I didn't understand" moments |
| 4 | **Calendar and meetings**, with drafts to WhatsApp, SMS and email. First without sign-in and with a Jitsi link, then Meet | L | 1 | "Set up a meeting with Jane tomorrow" |
| 5 | **People and promises** | L | 1; better with 3 | The Diktafone half |
| 6 | **Automations:** time and Bluetooth first, then places and Wi-Fi | L | 1 | The Shortcuts half |
| 7 | **Money:** who owes whom, then bills, then expenses | M + L | 1; names from 5 | |
| 8 | **The self-planning calendar** | L | 2, 4 | The Reclaim half |
| 9 | **Capture extras:** widget and tile, screenshots, WhatsApp import, weekly count | S to M each | 1 | Any of these can move earlier |

Slice 1 replaces step 3 of the v0.45 plan. History and Undo belong in it: added later, every write would be changed twice.

### Slice 1, in detail

| Part | What | Done when |
|---|---|---|
| **1a. Typed, on the phone** | Parser; a Thought turns into a Task in place, with no duplicate; the **Make this a reminder?** button; setting the time by hand; receipt, history, Undo, Done; an ordinary notification; Tasks kept off the Inbox | "kal shaam 5 baje dentist ko call karna", typed in airplane mode, shows the right date, notifies the next day with the app closed, and can be undone so that it doesn't |
| **1b. With the desktop** | Sync with merging, the desktop's list and notification, Snooze | A Task finished on one device and moved on the other keeps both changes |
| **1c. By voice** | The same request from a recorded memo, linked to it; deleting a Task from the phone | It works in both transcription modes, and a voice note shared in from someone else does nothing |

1a is useful by itself and is the point to stop and judge. While only 1a exists, Tasks stay on the phone, and the app says
so.

**Try before building:**

1. **Does the notification come?** A throwaway test build, overnight, on the user's phone: app swiped away, phone
   restarted and left locked, battery saver on, notifications muted, permission withdrawn, time zone changed. If this
   fails, the plan changes.
2. **Does the parser understand the user?** 100 phrases, 40 Hinglish, 30 Hindi, 30 English, invented or approved by the
   user, each typed and also spoken through the phone's own recognizer. The set includes sentences that must do nothing.

**The bar for acting without a tap** (recommended), measured separately for each language, typed and spoken: no wrong date,
time or meaning among the requests it acts on, and at least 80% of the clear ones handled without a question. A combination that misses
the bar shows a card instead. After release, a correction becomes a new test phrase only in made-up words, so no private text
ends up in the tests. The research suggests a stricter bar, 300 correct cases in a row per language, which suits a
product for strangers. For one user's visible, undoable reminders the smaller set is proportionate. It isn't proof of
safety, which is why everything harder to undo needs a tap at any score.

**Not in it:** repeats, the model, calendar access, wake-up alarms, people.

**Stated limit:** the phone normally syncs only while the app is open; sharing something to Tesseract also syncs briefly. So
a reminder made on the desktop notifies on the phone only after the phone has synced, and one ticked off on the desktop may still
notify there. The desktop says *waiting for your phone* until then. See decision 3.

## Decisions needed

1. **What may Alfie do without asking?** Recommended: the four levels above. The alternative is a tap for everything
   except reminders, which is simpler but makes routines and rescheduling tedious.
2. **Do Tasks belong on the Inbox?** Today each would become an Inbox card, be grouped by Sync, and probably trigger duplicate
   suggestions. Recommended: they stay Objects, findable and taggable, but are on a Canvas only if the user puts them
   there. This amends ADR-0001.
3. **Reminders made on the desktop while the phone app is closed.** Recommended: ship slice 1 with the limit written
   down, then test a background sync every so often. It costs some battery and can never be instant without a cloud
   service.
4. **Reading bank SMS automatically.** Google has announced a programme in India that blocks apps downloaded through a
   browser, a chat app or a file manager if they ask to read or receive SMS. How many phones it covers isn't known, but it
   would put the whole Tesseract APK at risk. Recommended: leave the permission out of the normal app, and let the user share
   or paste messages. If automatic reading matters, a second, personal build could try it; that also has to be tested.
5. **Calendar before People?** The v0.45 plan has People straight after Chat. Recommended: calendar first, because
   it was on the must-have list and works from the phone's contacts without People.

Left for their own slice: whether Alfie's blocks are written into the user's real calendar or shown only in Tesseract;
whether the phone gets its own reader for bills; Google's review for a wider release.

## Main risks

| Risk | What limits it |
|---|---|
| A reminder doesn't come because of battery saving | Tested first, before anything is built. Settings shows what is blocking it, and Home lists missed reminders |
| A wrong time from a misheard word | The full date is on the card and in the notification. Unclear times are asked |
| Too many cards, and the user stops reading them | Guesses stay on the memo they came from, grouped, and never pile up on Home |
| An action happens twice | One owner, one receipt per request, look before repeating |
| Private text outlives its Vault | History and notifications are cleared with the Vault and blanked on Purge |
| Text in a saved item gives Alfie orders | Imported text can't choose a recipe, and the code that carries actions out checks where the words came from |
| The phone is slowed or heated | The rules need no model. The model runs once per unclear request, never in the background |
| The whole is too big | Each slice is useful alone. Stopping after any of them leaves a complete app |

## Not verified

- Anything on a device: alarms, battery savers, waiting times, the model's accuracy on the user's speech.
- Whether the model answers fast enough beside speech recognition on 8 GB of memory.
- Google's current rules for this exact app. Policies were read on 2026-12-28; no store or review was asked.
- Whether Google sign-in on a published but unreviewed project really lasts longer than seven days.
- The UPI circulars were partly read through secondary sources. Check again before building bill splitting.
