package expo.modules.pipelineservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * v0.26 D1 (ADR-0041): the one mechanism Android offers for "keep doing minutes of
 * CPU work with the screen off". Not `expo-background-task` (WorkManager: deferred,
 * ~15-minute granularity, killed on a time budget — the worst possible fit for a
 * 30-minute whisper run) and not `expo-keep-awake`, which only covers the case
 * where the user sits and watches the screen, i.e. the case that already worked.
 *
 * D2: there is **no headless JS here**. Android does not freeze a process holding a
 * foreground service, so the ordinary `runPipelineQueue` on the ordinary JS thread
 * simply keeps running. A `HeadlessJsTaskService` would mean a second JS context, a
 * second op-sqlite connection to the same file, and a re-entrancy problem that
 * `pipeline.ts`'s module-level `running` flag could not see. This class's entire job
 * is to keep the process alive and unfrozen.
 */
class PipelineForegroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  companion object {
    const val ACTION_START = "expo.modules.pipelineservice.START"
    const val ACTION_STOP = "expo.modules.pipelineservice.STOP"
    const val EXTRA_TEXT = "text"

    const val CHANNEL_ID = "transcription"
    const val NOTIFICATION_ID = 0x7E55 // "TESS"

    /**
     * A held wake lock is the worst defect this phase can introduce: invisible,
     * expensive, and it outlives the app. Two hours is the backstop for a drain that
     * hangs — the same shape as `components/splash.tsx`'s unconditional 6-second exit
     * and the desktop's `DRAIN_TIMEOUT_MS`. It is a ceiling, not a schedule: the
     * normal path releases in `onDestroy`.
     */
    const val WAKE_LOCK_TIMEOUT_MS = 2L * 60L * 60L * 1000L

    /**
     * Set by [PipelineServiceModule] while it is alive. The Stop action on the
     * notification has to reach JS — stopping the service alone would leave the
     * queue looping in a process Android is now free to freeze mid-stage, which is
     * exactly the state this phase exists to remove. In-process callback rather than
     * a broadcast because the service and the RN host share one process by
     * construction (no `android:process` on the `<service>`).
     */
    @Volatile
    var onStopRequested: (() -> Unit)? = null
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      // Tell JS first: `stopSelf` only takes the service's own lifetime with it.
      onStopRequested?.invoke()
      stopSelf()
      return START_NOT_STICKY
    }

    val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Working…"
    ensureChannel()
    val notification = buildNotification(text)

    // `startForeground` must be called within ~5s of `startForegroundService`, so it
    // happens here on every command rather than in `onCreate` — an `update()` that
    // arrived before the first `start()` finished would otherwise leave the promise
    // unfulfilled and crash with ForegroundServiceDidNotStartInTimeException.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    acquireWakeLock()

    // NOT sticky, deliberately. If the system killed the process, the JS queue died
    // with it and there is nothing for a restarted service to keep awake — it would
    // hold a wake lock over an empty process until the 2-hour ceiling. `pending_pipeline`
    // is persisted, so the work resumes at next launch instead (D1/§"What the service
    // does not cover").
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    releaseWakeLock()
    super.onDestroy()
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Tesseract:pipeline")
    lock.setReferenceCounted(false)
    lock.acquire(WAKE_LOCK_TIMEOUT_MS)
    wakeLock = lock
  }

  private fun releaseWakeLock() {
    val lock = wakeLock
    wakeLock = null
    if (lock != null && lock.isHeld) {
      try {
        lock.release()
      } catch (_: RuntimeException) {
        // `release()` throws if the lock already timed out and was released under
        // us. That is the good case, not an error — and a throw here would mean the
        // service never finishes tearing down.
      }
    }
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    // IMPORTANCE_LOW: no sound, no heads-up. This notification is a receipt that the
    // phone is busy, not an interruption — and it is on screen for the whole run.
    val channel = NotificationChannel(CHANNEL_ID, "Transcription", NotificationManager.IMPORTANCE_LOW)
    channel.description = "Shown while voice memos are being transcribed on this phone."
    channel.setShowBadge(false)
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(text: String): Notification {
    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(this, CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(this)
      }

    // A stock system glyph, not the app mark. There is no notification drawable in
    // `res/` and adding one would mean a new asset outside `brand/geometry.ts`,
    // which is the only place icon artwork is allowed to come from (ADR-0040) — so
    // this phase ships with a silhouette Android guarantees exists rather than
    // hand-drawing one the brand generator does not know about.
    builder
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setContentTitle("Transcribing")
      .setContentText(text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)

    contentIntent()?.let { builder.setContentIntent(it) }
    builder.addAction(stopAction())

    return builder.build()
  }

  /** Tapping the body opens the app, the same as tapping the launcher icon. */
  private fun contentIntent(): PendingIntent? {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    return PendingIntent.getActivity(
      this,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun stopAction(): Notification.Action {
    val intent = Intent(this, PipelineForegroundService::class.java).setAction(ACTION_STOP)
    val pending =
      PendingIntent.getService(
        this,
        1,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    // `null as Icon?` rather than a bare `null`: `Notification.Action.Builder` is
    // overloaded on `(int, …)` and `(Icon, …)`, and an un-hinted null makes the
    // Kotlin overload resolution depend on which of the two the compiler considers
    // more specific. An icon-less action is fine — Android has not drawn action
    // icons in the notification shade since Nougat — but an ambiguous call is a
    // build failure, and this module's build failures surface at app launch.
    return Notification.Action.Builder(null as Icon?, "Stop", pending).build()
  }
}
