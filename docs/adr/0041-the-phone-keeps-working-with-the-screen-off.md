# 0041 — The phone keeps working with the screen off

**Status:** accepted (2026-09-15). **The two-queues question this ADR leaves open in its Consequences is settled by [ADR-0043](0043-the-phone-transcribes-what-it-hears.md)** (v0.28). *(Pointer added 2026-09-24.)* Applies [ADR-0030](0030-a-failed-job-must-say-why-and-say-it-unprompted.md) — written for the desktop's `sync_jobs` — to the phone's on-device pipeline, deliberately and by citation rather than re-derivation. Sits beside [ADR-0009](0009-laptop-only-backend-for-v1.md) D5's one-heavy-model-at-a-time rule, which it does not change.

**Amended 2026-12-29 by [ADR-0065](0065-three-sections-on-the-phone.md) (v0.45.1):** the queue is reached from the profile menu and from Settings; the dot in the Stream's header is gone with the Stream.

## Context

A voice memo recorded on the phone is transcribed on the phone: `whisper.rn` with `ggml-large-v3-turbo-q5_0.bin` (574 MB), CPU-only on Android, then Qwen3-1.7B Q8_0 (1.83 GB) for the title, summary and tags. The desktop has no whisper binary and no audio slot at all — `ai/slots.rs` registers exactly four (Text, Generative, Captioning, Image) and Settings says so. The audio does upload, but only as a stored file.

The report that prompted this phase was that recording several memos back to back leaves all of them untranscribed, permanently, with a UUID where the title should be. Three separate faults stack to produce exactly that, and none of them is a regression — all three have been true since v0.12 and only become visible when more than one memo is queued at once.

**The drain was foreground-only JS.** `runPipelineQueue` ran on mount, on every AppState `active`, and once after a recording. That is the whole trigger set. Lock the screen or leave the app and Android suspends the JS thread mid-whisper. Progress is persisted *between* stages but never *within* one, so the next foreground restarts that memo from zero — and because the queue was ordered `created_at ASC`, a 28-minute memo sat at the head and starved three short ones behind it for as long as it kept being interrupted. This is the fault that produces "back to back" specifically: a single memo always worked, which is what the report also said.

**Failures were silent and spent all three auto-retries in about a second.** `pipeline.ts` carried a bare `catch {}`: the error was discarded, nothing stored, nothing logged. The `for(;;)` retried immediately with no delay, so a stage that fails fast — a native OOM inside `initWhisper`, a truncated WAV — walked `transcribe` → `transcribe:1` → `transcribe:2` → `transcribe:failed` before the user could look at the screen. The only trace left anywhere was one red bubble with no reason on it.

**A memo with no transcript could never be named, on either app.** The desktop's `titleFor` fell through to `fileName(attachmentPath)`, and an upload is stored as `attachments/{the phone's uuidv7}.m4a` — that filename is the reported "gibberish". Worse, `enqueue_enrichment` gates on `has_content`, so a memo whose transcript never arrived is not even queued for a `title_summary` job. Nothing on the laptop would ever name it, however many times the backlog was re-enqueued.

## Decision

**The queue runs while the phone is locked, every failure records why, and the order is something you can see and change.**

### An Android foreground service, not a background task and not keep-awake

The work is minutes of continuous CPU per memo with no deadline, which is the exact shape `expo-background-task` handles worst: WorkManager is deferred, granular to about fifteen minutes, and killed on a time budget. `expo-keep-awake` would cover only the case where the user sits and watches the screen — the case that already worked. A foreground service with a persistent notification is the one mechanism Android offers for this.

`modules/pipeline-service/` is a local Expo module (Kotlin plus a TS wrapper), the first native module written in this repo; everything native before it arrived as a published package with its own plugin. The service is `foregroundServiceType="dataSync"`, `stopWithTask="false"`, on an `IMPORTANCE_LOW` channel called `transcription`, and it holds a `PARTIAL_WAKE_LOCK`.

**There is no headless JS.** Android does not freeze a process that holds a foreground service, so the existing `runPipelineQueue` keeps executing on the ordinary JS thread with the screen off. A `HeadlessJsTaskService` would mean a second JS context, a second op-sqlite connection to the same file, and a re-entrancy problem the module-level `running` flag could not see. The service's whole job is to keep the process alive and unfrozen; the queue's code does not change shape.

**The wake lock has a ceiling.** Two hours, hard, plus release in `onDestroy` and a stop in the drain's `finally`. A held wake lock is the worst defect this phase can introduce — invisible, expensive, and it outlives the app — so the timeout is the backstop for a drain that hangs, the same shape as `splash.tsx`'s unconditional 6-second exit and the desktop's `DRAIN_TIMEOUT_MS`. The service is `START_NOT_STICKY` for the same reason: if the process was killed the JS queue died with it, and a restarted service would hold a lock over nothing.

### One heavy model at a time, still

Whisper is 574 MB and Qwen3 is 1.83 GB, and `transcription.ts`'s `finally { ctx.release() }` is what stops them being resident together. **The service changes when the queue runs, never how many things run at once.** The `running` guard stays and the loop stays serial. This is the phone's version of the desktop's `make_room_for` and ADR-0009 D5; running two memos in parallel to go faster would OOM a mid-range phone.

### A failure carries a reason, and cannot spend three attempts in one second

ADR-0030's rule, applied here: `pipeline_error` stores why, and it is **cleared by success and only by success** — not by a retry, and not by "Retry all failed", or the screen goes blank at the exact moment the user is trying to find out what went wrong. `applyTranscript` and `applyMoldResult` are the only two writers that clear it.

`nextRetryDelayMs` backs off 30 seconds then 2 minutes; `listPendingPipeline` skips a row whose `pipeline_next_at` is in the future rather than spinning on it, and the drain — which is holding the service open anyway — sleeps until the earliest wake time rather than handing the work back to "whenever the app is next opened".

**A missing WAV fails once, terminally, and says so.** whisper.rn takes 16 kHz PCM and there is no m4a decoder on the phone, so the surviving compressed copy is useless as input and the recording cannot be retried into existence. It goes straight to `transcribe:failed` with "the recording is no longer on this device", and the queue screen says that instead of offering a retry that cannot work.

The one part of ADR-0030 that does **not** cross over is its notification channel. The phone already shows a persistent notification while the queue runs, and a second one for failures would be two notifications for one subsystem.

### The default order is unchanged; what changes is that you can see it

Shortest-first was offered and declined. Capture order is the order the Capture Stream shows, and a queue that silently disagrees with the list above it is a second source of truth.

So `pipeline_priority` is NULL for everything, and the order is `COALESCE(pipeline_priority, created_at) ASC` — which is precisely today's `created_at ASC` until something is dragged. A pinned priority is in the **same units** (epoch ms), so a dragged row can land anywhere in that sequence, including below rows that were never touched. A scheme that sorted pinned rows as a block ahead of unpinned ones could not express "send the 28-minute memo to the bottom", which is the one move the user actually asked for.

The list is its own route, `/transcription-queue`, reached from Settings and from a second dot in the Capture Stream's header — both entry points, as asked. It is a route rather than a sheet because drag-to-reorder inside `ui/sheet.tsx` fights the sheet's own pan gesture, and the row needs the width to show a stage, an attempt count and an error string at once.

Drag is hand-rolled on `Gesture.Pan` over fixed-height rows: `GestureHandlerRootView` has been mounted since v0.20.7 and reanimated 4 is already here, and a stale drag-list package against RN 0.85 would stack a native-linking risk on top of the native module this phase already adds. A **Move to top / Move to bottom** row action ships alongside it, because a feature reachable only by a gesture is a feature some people cannot reach.

### The four new columns are local-only and must never enter the push allowlist

`pipeline_error`, `pipeline_next_at`, `pipeline_started_at` and `pipeline_priority` join `wav_path`, `pending_pipeline` and `draft_tags` outside `api/sync.ts`'s `IncomingObject` literal — which **is** the allowlist, being spelled out rather than spread. They describe the phone's own CPU, not the Object, so under [ADR-0028](0028-the-pull-cursor-is-not-the-edit-clock.md)'s test — *a new mobile-visible write must decide which clock it moves* — they move neither. There is no desktop twin and there must not be one, exactly as with `stream_tombstones`.

## Consequences

- **The honest claim is "survives screen-off and app-switch on a stock device", not "always runs".** Battery optimisation on Xiaomi, Samsung and OnePlus kills long-running services by rules of their own, and `dataSync` on API 34+ has a documented daily time budget. Swiping the app out of Recents is a separate case: `stopWithTask="false"` keeps the service alive, but some OEMs tear the RN host down with it and then JS stops regardless. That case resumes at next launch, which the persisted `pending_pipeline` already makes safe. Claiming more would be claiming something no test in this repo can check.
- **This phase makes a 28-minute memo's 30–60 minutes of phone CPU *available*; it does not make it shorter.** Changing the Whisper tier is the single biggest lever on wall-clock time and is deliberately out of scope — it is a quality regression nobody asked for, and one phase, one variable.
- **The desktop transcription slot would make most of this redundant for long memos, and is still the right thing to settle before v1.0.** The audio is already uploaded and in the Vault; the desktop already has `sync_jobs`, three attempts, `last_error`, a rail badge and a Retry failed button — which is to say this phase builds a smaller copy of all of it on the phone. The counter-argument is why this was built first: mobile capture has to work with the laptop asleep, off, or a continent away. The failure mode to avoid is drifting into two queues without ever deciding.
- **An untranscribed memo now reads `Voice memo` on the desktop Canvas.** `titleFor` gains a `voice_memo` arm matched to `MemoView.tsx`'s existing `title ?? aiTitle ?? "Voice memo"` — the card and the detail view had been disagreeing about the same row. `enqueue_enrichment`'s `has_content` gate is deliberately **not** loosened: it is correct that the laptop cannot title a memo it has no transcript for, and loosening it would invent titles from nothing.
- **A row that failed before migration 10 shows "reason not recorded", never "no reason".** The columns are nullable with no backfill, the same third-state treatment ADR-0042 gives an unreported device: *has told us nothing* is a distinct claim from *there was nothing to tell*.
- **Migration 10 is one-way, like every migration here.** The columns are additive and every read in `queries.ts` spells its columns out, so an older APK ignores them rather than breaking — but it also ignores a pinned priority and will work the queue in its own order.
- **Almost nothing here can be settled by the suite.** It covers the reorder arithmetic, the backoff schedule and the migration's column list, and that is all: every load-bearing claim this phase makes is about a phone with its screen off, and there is no emulator in CI. `docs/records/mobile_test.md` § v0.26 and `docs/records/user_test.md` § v0.26 are what close it, and they need a real APK.
- **This is the first native module in the repo, and a linking mistake surfaces at app launch rather than at compile.** Two of the three unknowns were closed by running Gradle rather than reasoning about them: `./gradlew projects` lists `:pipeline-service`, so autolinking does find `./modules` with no registration anywhere, and `./gradlew :pipeline-service:compileDebugKotlin` is BUILD SUCCESSFUL. What is left is runtime — whether the module registers under the name JS asks for, and whether Android actually grants the service on a given phone. The APK it lands in already carries v0.24.8, v0.24.10, v0.24.12 and v0.24.13, none of which has run on a phone, so a launch failure there still has several candidate causes; building and installing an APK of the current state *before* this one would cut that down.
- **The `<service>` is declared twice on purpose, and a test holds the two together.** The committed manifest is what ships; the config plugin exists so a `prebuild --clean` regenerates it. That is the same two-copies-of-one-fact arrangement as the splash, which is where this repo learned what it costs (`MARK_DP` / `0.4507`, generated from one source only since v0.24.12). Neither copy can generate the other here, so `scripts/lib/pipeline-service-manifest.test.ts` asserts they agree — and also ties the manifest's class name, `expo-module.config.json`'s module name, the Kotlin `Name()` and the JS `requireOptionalNativeModule` string to each other, because every mismatch among those is silent by design: `requireOptionalNativeModule` returns null and the wrapper no-ops.
