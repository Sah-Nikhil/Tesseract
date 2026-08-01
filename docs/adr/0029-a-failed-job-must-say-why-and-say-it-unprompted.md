# ADR-0029: A failed background job must say why, and say it unprompted

**Status:** Accepted (v0.20.4)
**Date:** 2026-08-01

## Context

The AI pipeline is opportunistic and invisible by design. Nothing about a note
tells you an embedding is owed, and nothing should — the point of ADR-0008's split
is that enrichment happens without being asked for.

The cost of that design is that its failures are invisible too, and v0.20.3 is what
that costs in practice. One `embed_text` job failed on every drain for days. The
whole visible surface of that state was one row in Settings → Job queue:

```
embed_text | failed | 1
```

Two things were missing, and they are different problems.

**The queue could not say why.** `sync_jobs` recorded a status and an attempt count.
`jobs::mark` took `ok: bool`, so every failure site in the drain read
`Err(_) => mark(conn, &job_id, false)`. The error existed at that moment in all
eight branches and was thrown away on the spot. Recovering it meant copying the live
Vault out, querying it by hand, and booting a real llama-server to replay the input —
to recover a sentence the server had already produced and handed us:

    input (3983 tokens) is too large to process.
    increase the physical batch size (current batch size: 512)

**Nothing said anything at all.** The failure was found because the user happened to
open a Settings sub-screen and read a table. There was no badge, no notification, no
toast, no mention in the Sync summary. A pipeline whose failures are only visible to
someone already looking for them has no failure reporting; it has an audit log.

This is a recurring shape here, not one incident. v0.19.5's whole ADR (0025) exists
because `embedded: 0 · 0 filed · 0 loose · 0 new` was returned as *success* for ten
days while 14 of 21 Objects were invisible. `SyncSummary.awaiting_embedding` was
added precisely so a stalled drain could not read as an idle vault. That fix was
correct and narrow: it made one number honest. It did not make the pipeline able to
report a failure.

## Decision

**A background job that gives up records the reason, and the app volunteers that
something is wrong.**

Three parts, in dependency order:

1. **One writer, and it cannot record a failure without a reason.** `jobs::mark`
   takes `Result<(), String>`, not `bool`. There is no way to spell "this failed"
   that does not carry the text. The two hand-rolled copies of the attempts/`failed`
   SQL (`insights`, `trash`) route through it, so the reason cannot be recorded in
   three places and forgotten in a fourth. This mirrors `write_vec_row` (ADR-0025)
   and `densify_quick_open` (v0.20): where correctness depends on every caller doing
   the same thing, there is one function and the type system points at it.

2. **`last_error` is cleared by success, and only by success.** It survives the move
   back to `pending` that both retry paths perform. A retry that wipes the reason
   blanks the badge and leaves the queue describing a job it can no longer explain,
   which is the state being fixed.

3. **Two channels, because they answer different questions.** A **badge** on the
   Settings rail entry — passive, always visible, ungated. A **notification** when a
   drain leaves new failures behind — active, gated on `notifyJobFailures`, and
   subject to `tray::report_sync`'s existing rule: OS notification when the window is
   hidden, in-app toast when it is visible, never both.

The count reported is **new failures from that pass**, never the running total. A
total re-announces the same dead job on every drain, which trains the user to ignore
the channel — the failure mode that makes a notification worse than silence.

## Consequences

- Diagnosing the next v0.20.3 is reading one line in Settings instead of a database
  dig and a model replay.
- The Inspector can explain an Object that is behaving oddly. This matters more than
  it sounds: an Object with no embedding is absent from Sync's `INNER JOIN` entirely,
  so it silently gets no tags and joins no Collection while looking perfectly normal.
- **Auto-retry on launch becomes defensible.** It was previously a bad idea for a
  good reason — re-running doomed work hides the symptom. That objection holds only
  while nothing can see the symptom. With the reason recorded and the badge present,
  a job that fails again is loud, so the once-per-launch retry recovers genuinely
  transient failures (model not yet downloaded, file still being written, a network
  blip on a link preview) without buying silence. It stays **once per launch, never
  on a timer**: a loop would rediscover v0.20.3's shape of retrying impossible work
  forever.
- `last_error` is bounded at the write site (`ERROR_MAX_CHARS`). Capping it is the
  direct lesson of v0.20.3, where unbounded model text reached somewhere that assumed
  it was short.
- Turning notifications off silences the interruption, never the record. The badge is
  deliberately not gated on the setting.
- **Not done here:** no `last_error` history (one column, latest failure — a personal
  Vault does not need a failure table), and nothing in the suite exercises a real
  model. The second is the remaining half of v0.20.3's lesson: every test added for
  it is a pure function, so a model swap or a changed flag still passes green and
  fails in production. `scripts/api-smoke.ps1` is the precedent for what closing that
  would look like.
