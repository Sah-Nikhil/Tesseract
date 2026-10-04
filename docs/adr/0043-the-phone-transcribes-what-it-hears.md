# 0043 — The phone transcribes what it hears; the desktop transcribes what it cannot

**Status:** accepted (2026-09-17); **amended by [ADR-0049](0049-the-phone-drafts-the-desktop-finalises.md) (2026-09-30)**: a transcript the phone made with a shortened Whisper window is a draft the desktop re-transcribes and replaces, the one case where both devices transcribe the same memo. **Amended again by [ADR-0050](0050-who-transcribes-a-phone-memo-is-a-setting.md) (2026-09-30)**: who transcribes is a user setting (`both`, `phone`, `desktop`), so the user may choose that the phone transcribes nothing. Settles the open question [ADR-0041](0041-the-phone-keeps-working-with-the-screen-off.md) left in its own Consequences — *"the desktop transcription slot would make most of this redundant for long memos, and is still the right thing to settle before v1.0 … the failure mode to avoid is drifting into two queues without ever deciding."* This is that decision. It does not change [ADR-0008](0008-ai-layer-architecture.md)'s engine choice (whisper.cpp, large-v3-turbo) and does not weaken [ADR-0009](0009-laptop-only-backend-for-v1.md)'s offline guarantee. The mechanism it needs on the desktop is [ADR-0044](0044-the-desktop-gets-an-audio-slot.md).

## Context

Transcription today happens in exactly one place: `whisper.rn` on the phone, driven by `src/ai/pipeline.ts`, entered from exactly one writer — `app/(tabs)/index.tsx:174` sets `pending_pipeline = 'transcribe'` at the moment a recording stops. The desktop has no whisper binary and no audio slot; `ai/slots.rs` registers four (Text, Generative, Captioning, Image).

That single writer is the whole problem, and it surfaced as a report whose obvious reading is wrong. Voice memos captured before the current install show **"Transcription pending…"** in the Capture Stream and **do not appear in `/transcription-queue`**, which reads as a v0.26 regression. It is not one. Three separate facts produce it and all three predate v0.26:

**The Stream's label never consulted the queue.** `CaptureBubble.tsx:131` prints `'Transcription pending…'` whenever `object.content` is empty and no stage is set. The branch's own comment says the row is *"either done (mobile_draft/desktop) or never started"* — it knows the two cases differ, and prints the same string for both. So the label promises work that nothing has been asked to do.

**A memo that arrives by sync has no pipeline state, by design.** `upsertFromServerInTx` (`db/queries.ts:373-383`) deliberately excludes `pending_pipeline` and `wav_path` from both the INSERT and the ON CONFLICT UPDATE, because a server pull must never clobber mobile-local pipeline state — the same rule that stops a pull blanking `pipeline_error`. Correct, and it means a pulled memo is never enqueued by anything. Nothing anywhere nulls `pending_pipeline` while leaving content empty: success writes content, failure writes `:failed`, and `:failed` rows *are* shown by the queue screen. So an empty queue alongside an empty transcript can only mean the row never had a stage.

**And the phone could not transcribe it anyway.** Whisper's input is the 16 kHz mono WAV the recorder writes alongside the m4a (`useMemoRecorder.ts:140`), deleted after a successful transcribe. A pulled memo has only the compressed m4a, and there is no AAC decoder on the phone — ADR-0041 already recorded this and made it terminal-on-first-attempt so the row would not retry into a wall forever.

Every one of those memos is intact on the desktop as `attachments/{uuid}.m4a`. The audio was never lost. Only the ability to act on it was, and only on the device that happens to be worse at the job.

The reinstall is not an edge case. It is the ordinary consequence of moving from a locally-signed APK to a CI-signed one, which forces Android to uninstall rather than update, which drops the phone's SQLite, after which sync restores every object — without the pipeline columns that never cross the wire. **Any user who reinstalls loses the ability to transcribe everything they recorded before.** That is the defect this decision exists to remove.

## Decision

**Ownership follows capability, and it is explicit. One owner per memo, stored on the row.**

### The phone owns what the phone records

Unchanged, and deliberately so. A memo recorded on the phone is transcribed on the phone, starting immediately, with no dependency on the desktop being reachable, awake, or on the same continent. This is not a performance preference that a faster machine can win — it is [ADR-0009](0009-laptop-only-backend-for-v1.md)'s guarantee that *"captured data is never lost, since on-device transcription and the Capture Stream never depend on connectivity"*, and v0.26 built a foreground service specifically so that it holds with the screen off.

Nothing in this ADR moves the default. The phone remains the primary transcriber.

### The desktop owns only what the phone provably cannot do

Three triggers, and the first is the one that matters:

1. **No WAV, but audio exists.** `wav_path IS NULL` (or the file is gone) and the object has an audio attachment. This is every pre-existing memo, every memo after a reinstall, and every memo restored to a replacement phone. The phone cannot decode it; the desktop can. Automatic.
2. **The phone tried and gave up.** A row at `transcribe:failed`. Offered, not automatic — the user already sees the reason on the row (ADR-0030), and a failure the desktop would hit too should not silently ping-pong.
3. **The user handed it over.** An explicit action on `/transcription-queue`. Always available, whatever the row's state.

### There is no automatic length threshold, and that is a decision, not an omission

The tempting rule — *"memos over N minutes go to the desktop, it has a GPU"* — is wrong, and it was proposed and rejected during this decision. Auto-deferring to the desktop means auto-deferring to a machine that may be asleep, off, or hours away. The 28-minute memo is exactly the one a user most wants transcribed, and silently routing it to an unreachable device converts "slow" into "never", with no error, because nothing failed. It reintroduces the connectivity dependency the offline pillar exists to forbid, and it does so precisely in the worst case.

Length is a reason to *offer* the hand-off, never to take it. Trigger 3 covers it, with the user looking at the screen.

### One owner, recorded as state

The invariant: **a memo is claimed by exactly one queue at a time, and the claim is a stored value, not a race.** The phone's `pending_pipeline` gains a value meaning *not mine — the desktop has it*, set when the hand-off is made and cleared when a transcript arrives through ordinary sync. While it is set, `listPendingPipeline` skips the row and the queue screen shows it as handed over rather than hiding it.

Without this, both devices transcribe the same audio: wasted GPU on one side, minutes of phone CPU and battery on the other, and two writers racing to set `content` under last-write-wins. The state is the whole point of deciding rather than drifting.

A hand-off is reversible — the user can take it back while the desktop has not started — and a desktop that never picks the job up must not strand the memo: an unclaimed hand-off older than a threshold returns to the phone.

## Consequences

- **The pre-existing memos become transcribable without any mobile code.** Trigger 1 runs entirely on the desktop, against audio the desktop already stores. `v0.28` fixes the reported problem on its own; the phone-side hand-off UI is `v0.29` and is not on the critical path.
- **The Stream's label stops lying, and gains a real state to report.** `CaptureBubble`'s no-stage branch currently claims pending work for a row nothing owns. It becomes: a stage → what that stage is doing; handed over → "Transcribing on the desktop"; nothing and no content → "No transcript" plus, once `v0.29` lands, the action that fixes it. The fix to the false "pending" string does not wait for either phase.
- **The phone keeps a whisper model it will still need.** 574 MB stays on the device. Trigger 1 does not make the phone's copy redundant — it is what serves the offline pillar — and this ADR explicitly refuses the optimisation of dropping it once the desktop can transcribe.
- **The desktop needs an audio slot it does not have**, including an AAC decoder, since it stores m4a and whisper eats PCM. That is [ADR-0044](0044-the-desktop-gets-an-audio-slot.md); this ADR depends on it but does not specify it.
- **Two queues now exist on purpose, with a rule stating which owns what.** ADR-0041 named "drifting into two queues without ever deciding" as the failure mode. Two queues was never the danger — an undecided boundary was. The boundary is capability, the claim is a stored state, and the hand-off is visible in both directions.
- **A memo whose audio never reached the desktop is still unrecoverable**, and honestly so. Trigger 1 requires an attachment on the desktop. If the phone died before its first sync, there is nothing anywhere to transcribe, and the row says that rather than offering an action that cannot work — the same discipline ADR-0041 applied to the missing WAV.
