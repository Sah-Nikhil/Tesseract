package expo.modules.pipelineservice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * v0.26 (ADR-0041): the three-call surface `ai/pipeline.ts` drives —
 * `start(text)` when a drain begins, `update(text)` as each memo comes up, `stop()`
 * in the drain's `finally`. Nothing here decides anything; the queue's shape is
 * unchanged and lives entirely in JS (D2).
 *
 * Every entry point returns a Boolean instead of throwing. A foreground service is
 * refused rather than granted in several ordinary situations — Android 12+ forbids
 * starting one from the background, and OEM battery policies have rules of their
 * own — and none of them is a reason to fail a transcription that would otherwise
 * run fine while the app is open. The caller treats `false` as "no service, carry
 * on".
 */
/** audio-studio's recording service (`@siteed/audio-studio`, AudioRecordingService.kt). */
private const val AUDIO_STUDIO_SERVICE = "net.siteed.audiostudio.AudioRecordingService"

class PipelineServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PipelineService")

    // The notification's Stop action has to reach JS: stopping the service alone
    // leaves the queue looping in a process Android may then freeze mid-stage.
    Events("onStopRequested")

    OnCreate {
      // v0.37.2: before any recording can start (a module is created with the JS runtime).
      RecorderCrashStop.install()
      PipelineForegroundService.onStopRequested = { sendEvent("onStopRequested", Bundle()) }
    }

    OnDestroy {
      // A stale callback would hold a reference to a dead module and send events
      // into it after a reload.
      PipelineForegroundService.onStopRequested = null
    }

    Function("start") { text: String -> startOrUpdate(text) }

    Function("update") { text: String -> startOrUpdate(text) }

    // v0.31.1: audio-studio starts its foreground service for `keepAwake` but its stop
    // path takes it down only when `showNotification` was set (AudioRecorderManager
    // `stopRecording`). With notifications denied that stays false, so the service
    // outlived every recording and kept the app in Android's "active apps" until it
    // was killed. Its `onDestroy` only drops the foreground state, so stopping it from
    // here after the recorder has finished is safe. By class name, so this module
    // needs no compile dependency on the library.
    Function("stopRecordingService") { stopAudioStudioService() }

    Function("stop") {
      val context = appContext.reactContext ?: return@Function false
      try {
        context.stopService(Intent(context, PipelineForegroundService::class.java))
        true
      } catch (_: Throwable) {
        false
      }
    }

    // One-tap AI setup: device facts for the speech-model ranker (DeviceProbe.kt).
    Function("hardwareProfile") {
      val context = appContext.reactContext ?: return@Function null
      DeviceProbe.hardwareProfile(context)
    }

    // A coroutine on the IO dispatcher, not a plain AsyncFunction: those share Expo's one
    // native queue, and hashing a 1.8 GB file there would stall SecureStore and every file
    // move behind it for seconds (apps/mobile/CLAUDE.md, "Expo async calls share one thread").
    AsyncFunction("sha256File") Coroutine { path: String ->
      withContext(Dispatchers.IO) { DeviceProbe.sha256File(path) }
    }

    // Atomic same-folder replace for promoting a verified model (DeviceProbe.renameAtomic).
    AsyncFunction("renameFile") Coroutine { from: String, to: String ->
      withContext(Dispatchers.IO) {
        DeviceProbe.renameAtomic(from, to)
        true
      }
    }

    Function("memorySnapshot") {
      val context = appContext.reactContext ?: return@Function null
      DeviceProbe.memorySnapshot(context)
    }

    Function("resetPeakRss") { DeviceProbe.resetPeakRss() }

    // v0.37 (ADR-0058, 2026-12-12): who ended a cut-off recording (DeviceProbe.recentExits).
    Function("processId") { DeviceProbe.processId() }

    Function("recentExits") { max: Int ->
      val context = appContext.reactContext ?: return@Function null
      DeviceProbe.recentExits(context, max)
    }

    // v0.37 fix round 1: the recording part's token in this process's exit record, and the
    // swipe watch (RecorderTaskWatchService) that writes the task-removal marker.
    Function("setRecordingToken") { token: String ->
      val context = appContext.reactContext ?: return@Function false
      DeviceProbe.setRecordingToken(context, token)
    }

    Function("startTaskWatch") { token: String ->
      val context = appContext.reactContext ?: return@Function false
      RecorderTaskWatchService.start(context, token)
    }

    Function("stopTaskWatch") {
      val context = appContext.reactContext ?: return@Function false
      RecorderTaskWatchService.stop(context)
    }

    Function("labDir") {
      val context = appContext.reactContext ?: return@Function null
      DeviceProbe.labDir(context)
    }
  }

  private fun stopAudioStudioService(): Boolean {
    val context = appContext.reactContext ?: return false
    return try {
      context.stopService(Intent().setClassName(context, AUDIO_STUDIO_SERVICE))
    } catch (_: Throwable) {
      false
    }
  }

  private fun startOrUpdate(text: String): Boolean {
    val context: Context = appContext.reactContext ?: return false
    val intent =
      Intent(context, PipelineForegroundService::class.java)
        .setAction(PipelineForegroundService.ACTION_START)
        .putExtra(PipelineForegroundService.EXTRA_TEXT, text)
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      true
    } catch (_: Throwable) {
      // ForegroundServiceStartNotAllowedException on API 31+, or an OEM policy
      // refusing outright. Swallowed on purpose — see the class comment.
      false
    }
  }
}
