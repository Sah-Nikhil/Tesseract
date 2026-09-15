# 0025 — A model slot owns its process, not a port

**Status:** accepted (2026-07-29). Refines [ADR-0008](0008-ai-layer-architecture.md) (swappable model slots) and [ADR-0009](0009-laptop-only-backend-for-v1.md) (per-batch load, idle unload — the RAM budget this supervision exists to serve).

## Context

v0.4 gave the embedding slot a subprocess supervisor: spawn `llama-server` on a fixed port, poll `/health` until something answers `200`, then send requests to that port. v0.5 copied the same twenty lines into `LlamaChat` for the generative and captioning slots. Three model slots, three copies, one shared assumption:

> if something answers `/health` on my port, my server is ready.

That is not a readiness check. It is a check that *the port is occupied*, and the two only coincide when nothing has ever gone wrong.

On 2026-07-29 a real vault showed what happens when they diverge. **Twelve orphaned `llama-server.exe` processes**, one per app launch going back ten days, the oldest still listening on `127.0.0.1:51737`. Every launch since had spawned a child that could not bind the port and died or hung at ~3MB. Every launch since had then asked `/health`, been told `200` by the four-day-old orphan, and declared its own dead child ready.

The damage was not the wasted RAM. It was that **15 `embed_text` jobs sat `pending` for ten days** and Sync reported success the whole time — `embedded: 0 · 7 filed · 0 new · 0 loose` — while 14 of the vault's 21 Objects had no embedding and were therefore invisible to clustering, to tag suggestions, and to the Sync summary itself. The user's report was "sync isn't creating containers", and every layer beneath that was returning `Ok`.

Three independent defects lined up, and each one alone would have been survivable:

1. **A fixed port is a shared resource with no owner.** Nothing arbitrates it. The first process to bind wins, including a process from a previous run of the app.
2. **`kill_on_drop` is not process cleanup.** It fires when the `Child` value is dropped — which a crash, a force-quit, or a `kill()` that hangs all skip. The leak compounds silently, one process per launch.
3. **The liveness question was never asked.** `try_wait()` was called once, before the spawn, to decide whether a *previous* child was still alive. It was never called after, when it would have revealed that the child we just started was already dead.

## Decision

**A slot owns a process. The port is an implementation detail the slot picks at spawn time, and readiness means "my child is alive and answering", never "the port answers".**

One supervisor, `models_host::supervisor::LlamaServer`, holds the process, the port, the readiness handshake and the kill for all three slots. `TextEmbedder` and `LlamaChat` keep only their request shapes. A fourth slot inherits the rules for free — which matters, because the reason this bug existed in triplicate is that the rules lived in the callers.

### Rule 1 — never spawn onto a port we could not just bind

`pick_port` binds the configured port itself, drops the listener and hands the port over. If the bind fails, it takes an ephemeral port instead. `LLAMA_PORT = 51737` and its siblings are now **preferences, not requirements**.

An orphan can still waste memory. It can no longer take a slot out of service, which was the actual failure. The alternative — refuse to start and tell the user to go kill a process — puts the recovery in the wrong hands.

This leaves a microscopic race: another process could claim the port between our bind and llama-server's. Rule 2 turns losing that race into a clean error rather than a silent misroute, which is the reason a race here is acceptable at all.

### Rule 2 — a health `200` only counts while our own child is alive

The readiness loop calls `try_wait()` **before** each health probe. A child that has exited ends the wait with an error naming the port, not with a `200` from whoever else is listening. This is the rule that makes the difference between "my server is up" and "the port is occupied" observable, and it is the one the old code could not express because it had already stopped holding the child by the time it started polling.

### Rule 3 — every kill is bounded

`kill()` is wrapped in a 5s timeout, and `kill_if_idle` takes the child lock with `try_lock`, not `lock`. An unbounded `kill().await` holding the child mutex is a plausible cause of the wedged drain loop described below, and a slot that is mid-spawn or mid-request is by definition not idle, so waiting to ask is pointless as well as dangerous. Exceeding the timeout leaks a process, which Rule 1 has already made harmless and the startup sweep will clean up. Blocking forever is not recoverable.

### Orphans get reaped at startup, by exact path

`sweep_orphans` kills processes whose executable is exactly our `{ai_root}/bin/llama-server` — never a llama.cpp the user runs from their own directory. It runs once, in the background task, so the ~10ms process scan cannot delay the window.

Accepted limitation: a second instance of Tesseract sharing a vault would have its servers killed. Single-instance is the normal case for a single-user local app, and the alternative (a PID file) has worse failure modes — a stale PID that has been recycled points at an innocent process.

## Consequences

- **Ports are no longer predictable.** Anything that assumed `51737` — an external debugging script, a `curl` in a notebook — must read the port from the process arguments instead. Nothing in the repo did; `scripts/api-smoke.ps1` targets the app's own REST port, not a model slot.
- **Two supervision bugs become one.** The generative and captioning slots had the same defect and were fixed by the same change, without either being diagnosed separately. That is the argument for the shared module over three careful copies.
- **The orphans were not the cause of the stall.** Found after this ADR was written and left in deliberately: with the supervisor shipped and the app relaunched — one clean llama-server, no orphans — the 15 `embed_text` jobs were still stuck. The actual blocker was `INSERT OR REPLACE` against a `vec0` table, which sqlite-vec rejects, so re-embedding an already-embedded Object had never worked. Everything in this ADR remains correct and necessary (twelve leaked processes is a fact, and a slot that trusts a stranger's `/health` is a real defect); it was simply the outer of two stacked bugs. Recorded rather than quietly amended, because the sequencing is the lesson: a root cause that *explains* a symptom is not necessarily the one that *produces* it.
- **This ADR does not fix the drain.** The stuck `draining` flag that turned a spawn failure into ten days of silence is a separate defect with a separate fix (an RAII `FlagGuard` plus a drain timeout, `jobs::drain_embeddings`), and the Sync summary's new `awaiting_embedding` count is what makes the failure visible next time. Process supervision alone would have left a silent no-op, just a shorter one.
- **The exact await that wedged the drain was never identified.** The app had no log to read and the state was not reproducible after the orphans were killed. The fixes are structural — they remove the class (an unreleasable flag, an unbounded kill, an unverified readiness) rather than a specific line. That is deliberate, but it means this ADR closes a mechanism, not a confirmed single root cause. Recorded honestly in `docs/records/KNOWN_ISSUES.md` § v0.19.5.
