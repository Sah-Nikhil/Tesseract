package expo.modules.shareintent

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.SecureRandom

internal const val TAG = "TesseractShare"

/**
 * v0.31 (ADR-0048): the spool between Android's share sheet and the app.
 *
 * One folder per shared item, `<filesDir>/share-inbox/<id>/`, holding `entry.json` and
 * any file copied out of the sharing app. `filesDir` is the directory expo-file-system
 * calls `Paths.document`, so JS reaches the same files by the `dir` URI [list] adds.
 *
 * `entry.json` is written last, by rename, so a folder without one is a share that never
 * finished (a copy still running, or a process killed mid-copy). [list] ignores those and
 * [sweep] removes them once they are old enough that no copy can still be writing.
 *
 * Nothing here opens the database. What a share becomes is decided in TypeScript
 * (`lib/share-classify.ts`), next to `createCapture`, so the rules for a capture exist
 * once.
 */
internal object ShareSpool {
  const val FORMAT_VERSION = 1
  private const val DIR_NAME = "share-inbox"
  private const val ENTRY = "entry.json"
  private const val ENTRY_TMP = "entry.json.tmp"

  /** An orphan (no entry.json) older than this cannot belong to a live copy. */
  const val ORPHAN_AFTER_MS = 60 * 60 * 1000L

  // The id arrives back from JS in [remove]. Accepting only the shape [Uuid7] mints
  // keeps a bad value from naming a path outside the spool.
  private val ID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

  fun root(context: Context): File = File(context.filesDir, DIR_NAME)

  fun folder(context: Context, id: String): File = File(root(context), id)

  fun commit(context: Context, id: String, entry: JSONObject) {
    val dir = folder(context, id)
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("could not create $dir")
    val tmp = File(dir, ENTRY_TMP)
    tmp.writeText(entry.toString())
    if (!tmp.renameTo(File(dir, ENTRY))) throw IOException("could not commit $id")
  }

  /** The `file` object of a file entry, as `parseSpoolEntry` in `lib/share-classify.ts`
   *  reads it. One place for the share sheet and the Attach button (v0.31.13). */
  fun fileJson(item: ShareItem): JSONObject =
    JSONObject()
      .put("name", item.name)
      .put("mime", item.mime)
      .put("bytes", item.copied)
      .put("path", item.payloadName)

  /** Every finished entry, oldest first, each with `dir` (a file:// URI) added. */
  fun list(context: Context): List<String> {
    val dirs = root(context).listFiles { f -> f.isDirectory && ID_RE.matches(f.name) } ?: return emptyList()
    // UUIDv7 sorts by time, and [Uuid7] never repeats a millisecond, so name order is
    // share order, including the items of one multi-item share.
    return dirs.sortedBy { it.name }.mapNotNull { dir ->
      val entry = File(dir, ENTRY)
      if (!entry.isFile) return@mapNotNull null
      try {
        // "file://" + path, not `toURI()`, which writes the single-slash "file:/data/…"
        // form that expo-file-system does not take.
        JSONObject(entry.readText()).put("dir", "file://${dir.absolutePath}").toString()
      } catch (e: Exception) {
        // A corrupt entry is left on disk for inspection rather than deleted: it is
        // the only copy of what was shared.
        android.util.Log.w(TAG, "spool: unreadable ${dir.name}", e)
        null
      }
    }
  }

  fun remove(context: Context, id: String): Boolean {
    if (!ID_RE.matches(id)) return false
    val dir = folder(context, id)
    return !dir.exists() || dir.deleteRecursively()
  }

  /** Deletes unfinished folders older than [ORPHAN_AFTER_MS]. Returns how many. */
  fun sweep(context: Context, now: Long = System.currentTimeMillis()): Int {
    val dirs = root(context).listFiles { f -> f.isDirectory } ?: return 0
    var removed = 0
    for (dir in dirs) {
      if (File(dir, ENTRY).isFile) continue
      if (now - dir.lastModified() < ORPHAN_AFTER_MS) continue
      if (dir.deleteRecursively()) removed++
    }
    return removed
  }
}

/**
 * UUIDv7, the format `lib/uuid.ts` gives every Object id. The spool id becomes the
 * capture's object id, which is what makes the drain idempotent.
 *
 * Unlike `lib/uuid.ts` this never reuses a millisecond: a multi-item share mints its ids
 * inside one millisecond, and without the bump their order would be decided by the random
 * bits.
 */
internal object Uuid7 {
  private val random = SecureRandom()
  private var lastMs = 0L

  @Synchronized
  fun next(): String {
    var now = System.currentTimeMillis()
    if (now <= lastMs) now = lastMs + 1
    lastMs = now

    val b = ByteArray(16)
    random.nextBytes(b)
    for (i in 0 until 6) b[i] = (now ushr (40 - 8 * i)).toByte()
    b[6] = ((b[6].toInt() and 0x0f) or 0x70).toByte() // version 7
    b[8] = ((b[8].toInt() and 0x3f) or 0x80).toByte() // variant 10

    val hex = b.joinToString("") { "%02x".format(it) }
    return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-" +
      "${hex.substring(16, 20)}-${hex.substring(20)}"
  }
}

/**
 * "Send right away" or "Wait until I open Tesseract" (v0.31 D3). In SharedPreferences,
 * not AsyncStorage, because [ShareActivity] reads it without React Native.
 */
internal object ShareSettings {
  const val MODE_BACKGROUND = "background"
  const val MODE_WAIT = "wait"
  private const val PREFS = "tesseract.share"
  private const val KEY_MODE = "sync_mode"

  fun mode(context: Context): String {
    val stored = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_MODE, null)
    return if (stored == MODE_WAIT) MODE_WAIT else MODE_BACKGROUND
  }

  fun setMode(context: Context, mode: String): Boolean {
    if (mode != MODE_BACKGROUND && mode != MODE_WAIT) return false
    return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_MODE, mode).commit()
  }
}
