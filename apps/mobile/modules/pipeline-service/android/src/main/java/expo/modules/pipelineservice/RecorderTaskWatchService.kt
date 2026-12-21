package expo.modules.pipelineservice

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import android.os.Process
import java.io.File

/**
 * v0.37 (ADR-0058, 2026-12-12; fix round 1): the one signal that the user swiped the app away
 * while a voice memo was recording.
 *
 * audio-studio's own service stops the recording in `onTaskRemoved`, and the process often
 * survives (it may still hold a foreground service), so no `ApplicationExitInfo` is ever
 * written for that swipe. This plain started service runs only while a part records (JS starts
 * it with the part's token after writing the recording down, and stops it after every stop).
 * Android calls `onTaskRemoved` on every running service of the app when the user removes its
 * task; this one writes `files/recorder-task-removed` (token, pid, epoch ms), which the next
 * settle reads as "the user closed the app while this part was recording". It never decides
 * anything itself, never touches audio, and has no notification. `stopWithTask` is false in
 * the manifest, or Android would stop it instead of calling `onTaskRemoved`.
 */
class RecorderTaskWatchService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    intent?.getStringExtra(EXTRA_TOKEN)?.let { token = it }
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    val t = token
    if (t != null) {
      try {
        File(filesDir, MARKER_FILE).writeText("$t\n${Process.myPid()}\n${System.currentTimeMillis()}\n")
      } catch (_: Throwable) {
        // No marker: the part is kept (the in-doubt rule).
      }
    }
    token = null
    stopSelf()
  }

  override fun onDestroy() {
    token = null
    super.onDestroy()
  }

  companion object {
    const val EXTRA_TOKEN = "token"
    const val MARKER_FILE = "recorder-task-removed"

    @Volatile private var token: String? = null

    /** v0.37.2: the recording ended without a stop from JS (a crash): no marker for it. */
    fun forgetToken() {
      token = null
    }

    /** False when Android refuses the start (a background start, an OEM policy). */
    fun start(context: Context, token: String): Boolean =
      try {
        context.startService(Intent(context, RecorderTaskWatchService::class.java).putExtra(EXTRA_TOKEN, token)) != null
      } catch (_: Throwable) {
        false
      }

    fun stop(context: Context): Boolean =
      try {
        token = null
        context.stopService(Intent(context, RecorderTaskWatchService::class.java))
      } catch (_: Throwable) {
        false
      }
  }
}
