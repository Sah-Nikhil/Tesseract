package expo.modules.shareintent

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArraySet

/**
 * v0.31 (ADR-0048, D3 "Right away"): runs the JS task registered in
 * `apps/mobile/index.ts` without an Activity. React Native's base class starts the
 * ReactHost when the process has none (bridgeless: `reactHost.start()`), or reuses the
 * running one when the app is already open, so a share never boots a second JS engine.
 *
 * The task drains the spool into the database, then syncs. Android may kill this
 * service at any point after the sharing app regains the screen. That costs only delay:
 * the drain is idempotent on the object id, and anything it wrote carries `needs_push`.
 *
 * **The JS task ends itself through [finishFromJs], not through React Native.** On RN
 * 0.85 Android, JS's `notifyTaskFinished` reaches nothing (no `HeadlessJsTaskSupport`
 * native module is registered), so the base class only learns a task ended from its
 * timeout. Measured on the phone (2026-09-28): the JS ended in 32 ms, Android froze the
 * process 9 s later, and a frozen process runs no timeout, so the service and its
 * `PARTIAL_WAKE_LOCK` outlived the task by minutes.
 */
class ShareDrainTaskService : HeadlessJsTaskService() {
  private val taskIds = CopyOnWriteArraySet<Int>()

  override fun onCreate() {
    super.onCreate()
    running = WeakReference(this)
  }

  override fun onDestroy() {
    if (running?.get() === this) running = null
    Log.i(TAG, "headless: service stopped")
    super.onDestroy() // releases the wake lock
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig {
    val reason = intent?.getStringExtra(EXTRA_REASON) ?: "share"
    Log.i(TAG, "headless: starting task ($reason)")
    val data = Arguments.createMap().apply { putString("reason", reason) }
    // Allowed in the foreground: "Open in Tesseract" can bring the app up while the task
    // is still starting, and refusing then would throw inside React Native.
    return HeadlessJsTaskConfig(TASK_KEY, data, TIMEOUT_MS, true)
  }

  override fun onHeadlessJsTaskStart(taskId: Int) {
    taskIds.add(taskId)
    Log.i(TAG, "headless: task $taskId running")
    super.onHeadlessJsTaskStart(taskId)
  }

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    taskIds.remove(taskId)
    Log.i(TAG, "headless: task $taskId finished")
    super.onHeadlessJsTaskFinish(taskId)
  }

  /** Ends every task this service started, on the context that started them, then the
   *  service itself. `stopSelf` is not left to the base class: if a task id was never
   *  recorded, the service would otherwise keep its wake lock to the timeout. */
  private fun finishAll() {
    val context = reactContext
    if (context != null) {
      for (id in taskIds) HeadlessJsTaskContext.getInstance(context).finishTask(id)
    }
    stopSelf()
  }

  companion object {
    /** Must equal the key `apps/mobile/index.ts` registers. */
    const val TASK_KEY = "TesseractShareDrain"
    private const val EXTRA_REASON = "reason"

    /** After this, React Native stops tracking the task, when the process is not frozen.
     *  [finishFromJs] is what ends it in practice. */
    private const val TIMEOUT_MS = 60_000L

    @Volatile private var running: WeakReference<ShareDrainTaskService>? = null

    /** Must be called while the caller is in the foreground: a background service start
     *  is refused on Android 8+. `false` means refused; the share stays spooled and the
     *  app drains it on its next start. */
    fun start(context: Context, reason: String): Boolean =
      try {
        context.startService(Intent(context, ShareDrainTaskService::class.java).putExtra(EXTRA_REASON, reason))
        true
      } catch (e: Exception) {
        Log.w(TAG, "headless: start refused", e)
        false
      }

    /** The JS task's last call (`lib/share-task.ts`). Returns whether a service was
     *  running to stop; `false` also when the task ran inside the open app with no
     *  service, which is fine. */
    fun finishFromJs(): Boolean {
      val service = running?.get() ?: return false
      Handler(Looper.getMainLooper()).post { service.finishAll() }
      return true
    }
  }
}
