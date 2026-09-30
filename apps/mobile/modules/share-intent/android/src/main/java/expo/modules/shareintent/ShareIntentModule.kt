package expo.modules.shareintent

import android.content.Context
import android.net.Uri
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * v0.31 (ADR-0048): the JS face of the share target. The drain (`lib/share-drain.ts`)
 * reads and clears the spool through this; Settings reads and writes the timing mode.
 *
 * Every call degrades instead of throwing when there is no context, so a missing module
 * behaves like an empty spool, never like a crash at launch.
 */
class ShareIntentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ShareIntent")

    // Release builds strip `console`, so logcat has no JS logs. The drain reports
    // through here instead; `adb logcat -s TesseractShare` then shows the whole path,
    // native and JS, in one stream.
    Function("log") { message: String -> Log.i(TAG, "js: $message") }

    Function("listSpool") { context?.let { ShareSpool.list(it) } ?: emptyList<String>() }

    Function("removeSpoolEntry") { id: String -> context?.let { ShareSpool.remove(it, id) } ?: false }

    Function("sweepSpool") { context?.let { ShareSpool.sweep(it) } ?: 0 }

    Function("getSyncMode") { context?.let { ShareSettings.mode(it) } ?: ShareSettings.MODE_BACKGROUND }

    Function("setSyncMode") { mode: String -> context?.let { ShareSettings.setMode(it, mode) } ?: false }

    // The headless task's last call. See ShareDrainTaskService: React Native's own
    // "task finished" never reaches native on this version.
    Function("finishDrainTask") { ShareDrainTaskService.finishFromJs() }

    // A 30-minute voice note decodes for seconds, so it runs on the IO dispatcher and
    // never on the module queue, which every other Expo async call shares.
    AsyncFunction("decodeToWav") Coroutine { src: String, dest: String ->
      withContext(Dispatchers.IO) {
        AudioDecoder.decodeToWav(fileFromUri(src), fileFromUri(dest)).toDouble()
      }
    }

    // v0.31.13: the Stream composer's Attach button. Opens the system file picker and
    // spools every picked file like a share, so `lib/share-drain.ts` is the one capture
    // path for both. Resolves with a JSON string and never rejects (see FilePick).
    AsyncFunction("pickFilesToSpool") { mimeTypes: List<String>, promise: Promise ->
      try {
        picker.start(appContext.currentActivity, mimeTypes, promise)
      } catch (e: Exception) {
        Log.w(TAG, "attach: could not start", e)
        promise.resolve("{\"status\":\"error\",\"reason\":\"failed\"}")
      }
    }

    OnActivityResult { activity, payload ->
      picker.onResult(activity, payload.requestCode, payload.resultCode, payload.data)
    }

    OnDestroy { picker.close() }
  }

  private val picker = FilePick()

  private val context: Context?
    get() = appContext.reactContext

  /** expo-file-system hands out `file:///…` URIs; the decoder wants a path. */
  private fun fileFromUri(value: String): File =
    if (value.startsWith("file:")) File(Uri.parse(value).path ?: value) else File(value)
}
