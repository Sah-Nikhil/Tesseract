package expo.modules.transcribecpp

import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Who owns the one loaded transcribe.cpp model, and when it may be freed. Pure Kotlin (no
 * Android, no JNI: `free` and `nativeAbort` are injected) so `ModelLifecycleTest` can drive the
 * races with real threads; `TranscribeCppModule` holds one process-wide instance.
 *
 * Rules:
 * - Every load and run holds [lock] for its whole native call, and the model is only ever
 *   freed by whoever holds [lock]. So nothing frees a model a run is using.
 * - A load stores its handle inside the same non-cancellable unit as the native call (review
 *   S1). A JS reload or context teardown cancels Expo's coroutine scope; before this, the
 *   cancelled load threw after the native call returned and the model it loaded was never
 *   stored, so it could never be freed.
 * - A release that cannot get [lock] within [lockWaitMs] (a run stuck in native code) records
 *   "free everything loaded by an operation that started before me" ([pendingReleaseUpTo]);
 *   the holder frees on its way out (review S2). The release then tries the lock once more
 *   without waiting, because the holder may have left between the timed wait and the record.
 *   Operation sequence numbers make it exact: a model loaded by a load that started after the
 *   release was asked for is never freed by it.
 */
internal class ModelLifecycle(
  private val free: (Long) -> Unit,
  private val nativeAbort: (Long) -> Unit,
  private val lockWaitMs: Long = 5_000L,
  /** Test seam: runs between a release's timed wait giving up and its pending record. */
  private val onReleaseGaveUp: () -> Unit = {},
) {
  class Busy(message: String) : Exception(message)

  class NotLoaded : Exception("no model is loaded")

  private val lock = Mutex()
  private val opSeq = AtomicLong(0)
  private val nextRunId = AtomicLong(0)

  // Written only while holding [lock].
  @Volatile var handle: Long = 0
    private set
  @Volatile var modelPath: String? = null
    private set
  private var handleSeq = 0L

  // Highest operation sequence a release has asked to free. Written under synchronized(this).
  @Volatile private var pendingReleaseUpTo = 0L

  // Guarded by synchronized(this).
  private var currentToken: String? = null
  private var currentRunId = 0L
  // Tokens aborted before their run started. Bounded: runEngineCall unsubscribes its abort
  // listener once a job settles, so a token only lands here when the abort races the call;
  // 64 is far more than can be in flight (review N8).
  private val preAborted = LinkedHashSet<String>()

  /**
   * Frees any loaded model, then runs [nativeLoad] and stores the handle it reports through
   * `store` (0 = nothing loaded). [nativeLoad] runs non-cancellable: store the handle inside
   * it, straight after the native call.
   */
  suspend fun <R> load(modelPath: String, nativeLoad: suspend (store: (Long) -> Unit) -> R): R {
    abortCurrent()
    if (!timedLock()) throw Busy("a transcription is still running and did not stop")
    val seq = opSeq.incrementAndGet()
    try {
      freeLocked()
      return withContext(NonCancellable) {
        nativeLoad { h ->
          if (h != 0L) {
            handle = h
            this@ModelLifecycle.modelPath = modelPath
            handleSeq = seq
          }
        }
      }
    } finally {
      freeIfReleased()
      lock.unlock()
    }
  }

  /**
   * Runs [nativeRun] on the loaded model under a fresh run id, or returns [abortedBeforeStart]
   * when [token] was aborted before the run began. Refuses (never queues) while another load
   * or run holds the lock: queued behind a stuck run it would never settle either.
   */
  suspend fun <R> run(token: String, abortedBeforeStart: () -> R, nativeRun: suspend (handle: Long, runId: Long) -> R): R {
    if (!lock.tryLock()) throw Busy("another transcribe or load is in progress")
    var runId = 0L
    try {
      val h = handle
      if (h == 0L) throw NotLoaded()
      synchronized(this) {
        if (!preAborted.remove(token)) {
          runId = nextRunId.incrementAndGet()
          currentToken = token
          currentRunId = runId
        }
      }
      if (runId == 0L) return abortedBeforeStart()
      return nativeRun(h, runId)
    } finally {
      synchronized(this) {
        if (currentRunId == runId) {
          currentToken = null
          currentRunId = 0
        }
      }
      freeIfReleased()
      lock.unlock()
    }
  }

  /** Synchronous: flips the native abort flag for [token]'s run, or remembers the token. */
  fun abort(token: String) {
    synchronized(this) {
      if (token == currentToken && currentRunId != 0L) {
        nativeAbort(currentRunId)
      } else {
        preAborted.add(token)
        while (preAborted.size > MAX_PRE_ABORTED) preAborted.remove(preAborted.first())
      }
    }
  }

  fun abortCurrent() {
    synchronized(this) {
      if (currentRunId != 0L) nativeAbort(currentRunId)
    }
  }

  /**
   * Frees the model loaded before this call. True when that model is gone on return; false
   * when a stuck run holds it, in which case the run frees it the moment it returns.
   */
  suspend fun release(): Boolean {
    val requestSeq = opSeq.get()
    abortCurrent()
    if (timedLock()) {
      try {
        if (handleSeq <= requestSeq) freeLocked()
      } finally {
        lock.unlock()
      }
      return true
    }
    onReleaseGaveUp()
    synchronized(this) {
      if (requestSeq > pendingReleaseUpTo) pendingReleaseUpTo = requestSeq
    }
    if (lock.tryLock()) {
      try {
        freeIfReleased()
      } finally {
        lock.unlock()
      }
      return true
    }
    return false
  }

  /**
   * Takes [lock] within [lockWaitMs]. The timeout is an asynchronous cancel: it can land after
   * `lock()` has succeeded, and `withTimeoutOrNull` then drops the result and returns null with
   * the mutex still held, so nothing would ever unlock it (review round 2, R2-1; reproduced 93
   * times in 40,000 boundary races). An owner token lets the timeout path see that it does hold
   * the lock and give it back before reporting the timeout.
   */
  private suspend fun timedLock(): Boolean {
    val owner = Any()
    if (withTimeoutOrNull(lockWaitMs) { lock.lock(owner) } != null) return true
    if (lock.holdsLock(owner)) lock.unlock(owner)
    return false
  }

  // Caller holds [lock].
  private fun freeIfReleased() {
    if (handle != 0L && handleSeq <= pendingReleaseUpTo) freeLocked()
  }

  // Caller holds [lock].
  private fun freeLocked() {
    val h = handle
    handle = 0
    modelPath = null
    handleSeq = 0
    if (h != 0L) free(h)
  }

  private companion object {
    const val MAX_PRE_ABORTED = 64
  }
}
