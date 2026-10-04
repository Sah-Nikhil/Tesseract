package expo.modules.shareintent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import expo.modules.kotlin.Promise
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * v0.31.13: the Stream composer's Attach button. Opens Android's own file picker
 * (`ACTION_OPEN_DOCUMENT`, no permission needed) and writes every picked file to
 * [ShareSpool] exactly as [ShareActivity] writes a shared one, so `lib/share-drain.ts`
 * turns picks and shares into captures by one path (ADR-0048). Nothing here decides an
 * Object Type or touches the database.
 *
 * The promise always resolves, with a JSON string `lib/attach-files.ts` parses:
 * `{"status":"cancelled"}`, `{"status":"error","reason":…}`, or
 * `{"status":"picked","items":[{id,name,mime,bytes,outcome}]}`, where `outcome` is
 * `spooled`, `too_large`, `unsupported`, `failed` or `batch_full`. It never rejects, so a
 * picker that misbehaves costs a toast, not a red screen.
 *
 * v0.31.19: one pick is capped like one share — [ShareItem.MAX_ITEMS] files and
 * [ShareItem.MAX_TOTAL_BYTES] in total. The picker allows multiple selection, so without
 * it the Attach button was simply the uncapped way in.
 */
internal class FilePick {
  private val copier = Executors.newSingleThreadExecutor()
  private var pending: Promise? = null

  @Volatile private var closed = false

  /** Called from the module's `pickFilesToSpool`. [mimeTypes] is `ATTACH_MIME_TYPES`;
   *  it only filters what the picker shows, and every file is checked again after. */
  fun start(activity: Activity?, mimeTypes: List<String>, promise: Promise) {
    if (activity == null) {
      promise.resolve(failure("no_activity"))
      return
    }
    val busy = synchronized(this) {
      if (pending != null) {
        true
      } else {
        pending = promise
        false
      }
    }
    if (busy) {
      // A second tap before the picker is on screen. The first call still owns it.
      promise.resolve(failure("busy"))
      return
    }
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*")
      .putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
      .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
    activity.runOnUiThread {
      try {
        activity.startActivityForResult(intent, REQUEST_CODE)
        Log.i(TAG, "attach: picker opened")
      } catch (e: Exception) {
        // ActivityNotFoundException on a phone with the Files app disabled, and anything
        // else Android throws here.
        Log.w(TAG, "attach: could not open the picker", e)
        settle(failure("no_picker"))
      }
    }
  }

  /** The module's `OnActivityResult`. Runs on the main thread, so the copy moves to
   *  [copier] at once; the picker's grant lasts while this app runs. */
  fun onResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != REQUEST_CODE) return
    if (synchronized(this) { pending } == null) return
    val uris = if (resultCode == Activity.RESULT_OK && data != null) urisOf(data) else emptyList()
    if (uris.isEmpty()) {
      Log.i(TAG, "attach: picker cancelled")
      settle(CANCELLED)
      return
    }
    val context = activity.applicationContext
    try {
      copier.execute { settle(spool(context, uris)) }
    } catch (e: Exception) {
      Log.w(TAG, "attach: could not start the copy", e)
      settle(failure("failed"))
    }
  }

  /** The module's `OnDestroy`: whatever was pending gets an answer. */
  fun close() {
    closed = true
    copier.shutdownNow()
    settle(failure("closed"))
  }

  private fun spool(context: Context, uris: List<Uri>): String {
    val results = JSONArray()
    val now = System.currentTimeMillis()
    var committed = 0
    /** v0.31.19: bytes this pick has already spooled, for the batch budget. */
    var spooled = 0L
    for (uri in uris) {
      val item = try {
        ShareItem.picked(context, uri)
      } catch (e: Exception) {
        Log.w(TAG, "attach: could not read a picked file", e)
        null
      }
      if (item == null) {
        results.put(JSONObject().put("name", uri.lastPathSegment ?: "file").put("mime", "").put("bytes", 0).put("outcome", "failed"))
        continue
      }
      if (item.state == ShareItem.State.COPYING && committed >= ShareItem.MAX_ITEMS) {
        // The count cap. Nothing is copied, so there is no folder to remove.
        item.state = ShareItem.State.SKIPPED
      } else if (item.state == ShareItem.State.COPYING) {
        try {
          when (SpoolCopy.copy(context, item, { closed }, { ShareItem.MAX_TOTAL_BYTES - spooled })) {
            SpoolCopy.Outcome.DONE -> {
              // One millisecond apart, like a multi-item share, so the Stream shows the
              // files in the order they were picked.
              ShareSpool.commit(context, item.id, entryFor(item, now + committed))
              committed++
              spooled += item.copied
              item.state = ShareItem.State.READY
            }
            SpoolCopy.Outcome.BATCH_FULL -> {
              item.state = ShareItem.State.SKIPPED
              ShareSpool.remove(context, item.id)
            }
            SpoolCopy.Outcome.TOO_LARGE -> {
              item.state = ShareItem.State.TOO_LARGE
              ShareSpool.remove(context, item.id)
            }
            SpoolCopy.Outcome.CANCELLED -> {
              item.state = ShareItem.State.FAILED
              ShareSpool.remove(context, item.id)
            }
          }
        } catch (e: Exception) {
          Log.w(TAG, "attach: copy failed for ${item.id}", e)
          item.state = ShareItem.State.FAILED
          ShareSpool.remove(context, item.id)
        }
      }
      results.put(
        JSONObject()
          .put("id", item.id)
          .put("name", item.name)
          .put("mime", item.mime)
          .put("bytes", if (item.copied > 0) item.copied else item.declaredBytes)
          .put("outcome", outcomeOf(item.state)),
      )
    }
    Log.i(TAG, "attach: ${uris.size} picked, $committed spooled")
    return JSONObject().put("status", "picked").put("items", results).toString()
  }

  /** A picked file's entry.json: a share's file entry without a source app. */
  private fun entryFor(item: ShareItem, sharedAt: Long): JSONObject =
    JSONObject()
      .put("v", ShareSpool.FORMAT_VERSION)
      .put("id", item.id)
      .put("sharedAt", sharedAt)
      .put("kind", "file")
      .put("file", ShareSpool.fileJson(item))

  private fun settle(json: String) {
    val promise = synchronized(this) {
      val p = pending
      pending = null
      p
    }
    try {
      promise?.resolve(json)
    } catch (e: Exception) {
      Log.w(TAG, "attach: could not answer JS", e)
    }
  }

  private companion object {
    /** Any constant no other module uses; expo-file-system's is 5394. */
    const val REQUEST_CODE = 0x7E5A

    const val CANCELLED = "{\"status\":\"cancelled\"}"

    fun failure(reason: String): String = JSONObject().put("status", "error").put("reason", reason).toString()

    fun outcomeOf(state: ShareItem.State): String = when (state) {
      ShareItem.State.READY -> "spooled"
      ShareItem.State.TOO_LARGE -> "too_large"
      ShareItem.State.UNSUPPORTED -> "unsupported"
      ShareItem.State.SKIPPED -> "batch_full"
      ShareItem.State.COPYING, ShareItem.State.FAILED -> "failed"
    }

    /** With `EXTRA_ALLOW_MULTIPLE`, several files come as ClipData and one file may come
     *  as either ClipData or `data`, depending on the picker. */
    fun urisOf(data: Intent): List<Uri> {
      val clip = data.clipData
      val fromClip = if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
      return fromClip.ifEmpty { listOfNotNull(data.data) }.distinct()
    }
  }
}
