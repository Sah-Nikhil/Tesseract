package expo.modules.pipelineservice

import android.os.Process
import android.util.Log
import java.lang.reflect.Method
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * v0.37.2 (ADR-0058, 2026-12-22): a crash ends the recording at once.
 *
 * Android's own uncaught-exception handler reports the crash and **waits for the crash dialog to
 * be dismissed** before it kills the process, up to five minutes, and Android shows that dialog
 * when an app crashes again within about two minutes. Only the crashed thread is stopped meanwhile:
 * audio-studio's recording thread went on reading the microphone for 304,660 ms (device run,
 * 2026-12-21).
 *
 * [install] puts a handler in front of Android's. On an uncaught exception on any thread (a
 * fatal JS error arrives here too: a release build rethrows it as a `JavascriptException`) it
 * stops the recorder, waits a moment for that, and then always hands the exception on. The audio
 * so far stays on disk and is settled at the next launch like any crash
 * (`lib/recording-interrupt.ts`). A crash in C++ code never gets here: Android ends the whole
 * process for it.
 */
object RecorderCrashStop {
  private const val TAG = "TesseractShare"
  private val installed = AtomicBoolean(false)

  /** Once per process; a React Native reload calls it again. */
  fun install() {
    if (!installed.compareAndSet(false, true)) return
    val recorder =
      try {
        AudioStudioRecorder()
      } catch (e: Throwable) {
        // A renamed class or method. `scripts/lib/recorder-crash-stop.test.ts` fails first.
        Log.e(TAG, "recorder: crash stop NOT installed: $e")
        return
      }
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler(
      RecorderCrashHandler(
        previous,
        recorder,
        killProcess = { Process.killProcess(Process.myPid()) },
        log = { Log.w(TAG, "recorder: $it") },
      ),
    )
    Log.i(TAG, "recorder: crash stop installed")
  }
}

/** What the crash handler needs from the recorder. */
internal interface CrashStoppable {
  /** A recording is open (also while paused). Never blocks. */
  fun isOpen(): Boolean

  /** Close it: the microphone, both files. May block, may throw. */
  fun close()
}

/**
 * audio-studio's process-wide recorder, by name: this module has no compile dependency on the
 * library. `cleanup()` is its synchronous stop (AudioRecord, the AAC's MediaRecorder, the WAV
 * header), and it clears `isRecording` only once both have stopped.
 */
internal class AudioStudioRecorder : CrashStoppable {
  private val companion: Any
  private val getInstance: Method
  private val isRecording: Method
  private val cleanup: Method

  init {
    val manager = Class.forName("net.siteed.audiostudio.AudioRecorderManager")
    companion = requireNotNull(manager.getField("Companion").get(null))
    getInstance = companion.javaClass.getMethod("getInstance")
    isRecording = manager.getMethod("isRecording")
    cleanup = manager.getMethod("cleanup")
  }

  override fun isOpen(): Boolean {
    val instance = getInstance.invoke(companion) ?: return false
    return isRecording.invoke(instance) as Boolean
  }

  override fun close() {
    // The recording ends with this crash: a swipe while the dialog is up must not be read as
    // "the user closed the app while recording", which discards the part.
    RecorderTaskWatchService.forgetToken()
    getInstance.invoke(companion)?.let { cleanup.invoke(it) }
  }
}

/**
 * Stops the recorder, then calls [previous]; it never swallows the exception.
 *
 * The stopping runs on its own thread, because the recorder's lock may be held elsewhere and the
 * crash report must not wait on it for more than [waitMs]. That thread goes on for as long as the
 * process does, so a recording whose start was under way at the crash is closed too. If a
 * recording is still open after [killAfterMs], the process is killed: by then Android has the
 * crash report, and only its dialog is keeping the process alive.
 */
internal class RecorderCrashHandler(
  private val previous: Thread.UncaughtExceptionHandler?,
  private val recorder: CrashStoppable,
  private val killProcess: () -> Unit,
  private val log: (String) -> Unit,
  private val waitMs: Long = 1_000,
  private val pollMs: Long = 100,
  private val killAfterMs: Long = 3_000,
) : Thread.UncaughtExceptionHandler {
  private val crashed = AtomicBoolean(false)

  override fun uncaughtException(thread: Thread, error: Throwable) {
    try {
      if (crashed.compareAndSet(false, true)) stopRecorder()
    } catch (_: Throwable) {
      // Whatever went wrong here, the crash itself is reported below.
    } finally {
      if (previous != null) previous.uncaughtException(thread, error) else killProcess()
    }
  }

  private fun stopRecorder() {
    val closed = CountDownLatch(1)
    try {
      daemon("recorder-crash-stop") {
        while (true) {
          if (closeIfOpen()) closed.countDown()
          Thread.sleep(pollMs)
        }
      }
      daemon("recorder-crash-kill") { killIfStuck() }
    } catch (_: Throwable) {
      // No memory for a thread: stop it from here.
      closeIfOpen()
      return
    }
    closed.await(waitMs, TimeUnit.MILLISECONDS)
  }

  /** True once no recording is open. */
  private fun closeIfOpen(): Boolean {
    if (!isOpen()) return true
    val started = System.nanoTime()
    try {
      recorder.close()
    } catch (e: Throwable) {
      log("crash: closing the recorder failed: $e")
    }
    if (isOpen()) return false
    log("crash: recording stopped in ${(System.nanoTime() - started) / 1_000_000} ms")
    return true
  }

  private fun killIfStuck() {
    var openMs = 0L
    while (true) {
      Thread.sleep(pollMs)
      openMs = if (isOpen()) openMs + pollMs else 0
      if (openMs >= killAfterMs) {
        log("crash: the recorder did not stop; ending the process")
        killProcess()
        return
      }
    }
  }

  private fun isOpen(): Boolean =
    try {
      recorder.isOpen()
    } catch (_: Throwable) {
      false
    }

  private fun daemon(name: String, body: () -> Unit) {
    Thread(body, name).apply { isDaemon = true }.start()
  }
}
