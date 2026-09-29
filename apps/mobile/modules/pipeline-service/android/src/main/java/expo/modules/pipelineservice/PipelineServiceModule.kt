package expo.modules.pipelineservice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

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
