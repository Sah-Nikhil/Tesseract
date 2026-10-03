package expo.modules.shareintent

import android.content.Context
import android.os.SystemClock
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * The one copy of a `content://` file into its spool folder, shared by [ShareActivity]
 * (a share) and [FilePick] (the Stream composer's Attach button, v0.31.13).
 *
 * It copies while the caller still holds the URI grant, counts into [ShareItem.copied],
 * and stops at [ShareItem.MAX_BYTES], because a sending app or a picker may not say how
 * big the file is. It never changes [ShareItem.state] and never removes the folder: the
 * caller decides what a stopped copy means. Failures throw; the caller catches.
 *
 * v0.31.16: it also stops at whatever [budgetLeft] has left of the batch's allowance, for
 * the same reason — a provider that declares no size would otherwise leave a whole batch
 * bounded only by `MAX_ITEMS × MAX_BYTES`, which is gigabytes of spool.
 */
internal object SpoolCopy {
  enum class Outcome {
    DONE,
    TOO_LARGE,
    CANCELLED,

    /** v0.31.16: the batch's remaining bytes ran out part-way through this file. The
     *  caller removes the folder and tells the user the batch was capped, not the file. */
    BATCH_FULL,
  }

  /** The copied file, `<spool>/<id>/payload.<ext>`. */
  fun payloadFile(context: Context, item: ShareItem): File = File(ShareSpool.folder(context, item.id), item.payloadName)

  fun copy(
    context: Context,
    item: ShareItem,
    cancelled: () -> Boolean,
    /** What is left of the batch's allowance, asked again as the copy runs: an earlier
     *  file in the same batch may have finished since. */
    budgetLeft: () -> Long = { Long.MAX_VALUE },
    onProgress: () -> Unit = {},
  ): Outcome {
    val uri = item.uri ?: throw IOException("not a file")
    val dir = ShareSpool.folder(context, item.id)
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("could not create $dir")
    val input = context.contentResolver.openInputStream(uri) ?: throw IOException("no stream")
    input.use { src ->
      FileOutputStream(payloadFile(context, item)).use { dst ->
        val buf = ByteArray(1 shl 16)
        var lastPost = 0L
        while (true) {
          if (cancelled()) return Outcome.CANCELLED
          val n = src.read(buf)
          if (n < 0) break
          dst.write(buf, 0, n)
          item.copied += n
          if (item.copied > ShareItem.MAX_BYTES) return Outcome.TOO_LARGE
          if (item.copied > budgetLeft()) return Outcome.BATCH_FULL
          val now = SystemClock.elapsedRealtime()
          if (now - lastPost > 150) {
            lastPost = now
            onProgress()
          }
        }
      }
    }
    return Outcome.DONE
  }
}
