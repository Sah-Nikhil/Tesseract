package expo.modules.shareintent

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView

/**
 * v0.31: one thing being shared, as the sheet shows it. A share of three photos is three
 * items, each with its own spool folder, so each becomes its own capture.
 */
internal class ShareItem private constructor(
  val id: String,
  /** A text share's text. Null for a file. */
  val text: String?,
  val subject: String?,
  /** A file share's content:// URI. Null for text. */
  val uri: Uri?,
  val name: String,
  val mime: String,
  /** What the sending app says the size is, or -1 when it does not say. */
  val declaredBytes: Long,
  initial: State,
) {
  enum class State {
    READY,
    COPYING,
    TOO_LARGE,
    FAILED,
    UNSUPPORTED,

    /** v0.31.16: refused because of the batch, not because of this file — the share
     *  held more files than [MAX_ITEMS], or more bytes than [MAX_TOTAL_BYTES]. */
    SKIPPED,
  }

  @Volatile var state: State = initial

  @Volatile var copied: Long = 0

  @Volatile var thumbnail: Bitmap? = null

  /** The first http(s) URL in a text share. The TS classifier decides what the capture
   *  becomes; this only decides whether the sheet offers a comment field. */
  val link: String? = text?.let { LINK_RE.find(it)?.value }

  val isText: Boolean get() = uri == null

  val family: Family = if (uri == null) (if (link != null) Family.LINK else Family.TEXT) else familyOf(mime)

  /** The copied file's name inside the item's spool folder. Never the sending app's
   *  name, which can hold any character, including a path separator. */
  val payloadName: String = "payload.${extensionFor(name, mime)}"

  // The row's views, owned by ShareActivity.
  lateinit var titleView: TextView
  lateinit var detailView: TextView
  lateinit var badgeView: TextView
  lateinit var thumbView: ImageView
  lateinit var tile: FrameLayout

  enum class Family(val badge: String) {
    LINK("LINK"),
    TEXT("TEXT"),
    PHOTO("PHOTO"),
    PDF("PDF"),
    VIDEO("VIDEO"),
    AUDIO("AUDIO"),
    OTHER("FILE"),
  }

  companion object {
    /** The desktop's attachment upload caps at ~210 MiB (`server/mod.rs`). A file past
     *  it would fail its push on every sync forever, so the sheet refuses it first. */
    const val MAX_BYTES = 200_000_000L

    /** v0.31.16: how many files one share may spool. A gallery multi-select of 60 videos
     *  is a normal thing to tap, and the sheet copies every file it accepts before
     *  anything is saved. */
    const val MAX_ITEMS = 20

    /** v0.31.16: how much one share may spool in total. `MAX_BYTES` is per file and
     *  never saw the batch, so 20 files could each pass it and still fill the phone. */
    const val MAX_TOTAL_BYTES = 500_000_000L

    private val LINK_RE = Regex("https?://\\S+", RegexOption.IGNORE_CASE)

    fun text(text: String, subject: String?) =
      ShareItem(Uuid7.next(), text, subject, null, "", "text/plain", text.length.toLong(), State.READY)

    /**
     * Everything the sending app handed over, as items. An `EXTRA_STREAM` file wins over
     * text: an app that shares a photo often adds a line of text too, and that line is kept
     * in the photo's spool entry rather than made into a second capture.
     *
     * **A ClipData URI is not a file when there is text.** Chrome shares a page as
     * `text/plain` with the URL in `EXTRA_TEXT` and the page's thumbnail in ClipData, which
     * is only the preview Android's share sheet draws. Reading ClipData first turned a
     * shared link into a photo of the site's logo (seen on the phone, 2026-09-28). ClipData
     * counts only for a share with no text and no `EXTRA_STREAM`.
     */
    fun parse(activity: Activity, intent: Intent?): List<ShareItem> {
      intent ?: return emptyList()
      val streams = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(streamExtra(intent))
        Intent.ACTION_SEND_MULTIPLE -> streamListExtra(intent)
        else -> return emptyList()
      }
      val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()
      val uris = streams.ifEmpty { if (text.isNullOrEmpty()) clipUris(intent.clipData) else emptyList() }
      if (uris.isNotEmpty()) return capBatch(uris.distinct().map { fileItem(activity, it, intent.type) })

      if (text.isNullOrEmpty()) return emptyList()
      return listOf(text(text, intent.getStringExtra(Intent.EXTRA_SUBJECT)))
    }

    /**
     * v0.31.16: bound a multi-file share, by count and by declared size.
     *
     * `ACTION_SEND_MULTIPLE` carries whatever the sending app put in it, and every
     * accepted file is copied into the spool before the user saves anything — a per-file
     * cap alone lets 60 photos through one at a time.
     *
     * Items over a cap stay in the list as [State.SKIPPED] rather than being dropped, so
     * the sheet says what it is not taking instead of quietly showing fewer rows than the
     * user picked. An item already refused for its own reason (unsupported, too large)
     * keeps that reason and costs nothing against the caps.
     *
     * Only declared sizes can be counted here, and a provider may declare none; the
     * running total of bytes actually read is checked again as each copy finishes
     * (`ShareActivity.copy`).
     */
    private fun capBatch(items: List<ShareItem>): List<ShareItem> {
      var taken = 0
      var bytes = 0L
      for (item in items) {
        if (item.state != State.COPYING) continue
        val size = item.declaredBytes.coerceAtLeast(0)
        if (taken >= MAX_ITEMS || bytes + size > MAX_TOTAL_BYTES) {
          item.state = State.SKIPPED
          continue
        }
        taken += 1
        bytes += size
      }
      return items
    }

    /** v0.31.13: a file picked with the Stream composer's Attach button. The same
     *  checks as a shared file (family, declared size), so a pick and a share of the
     *  same file become the same spool entry. */
    fun picked(context: Context, uri: Uri): ShareItem = fileItem(context, uri, null)

    private fun fileItem(context: Context, uri: Uri, intentType: String?): ShareItem {
      var name: String? = null
      var size = -1L
      try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
          ?.use { c ->
            if (c.moveToFirst()) {
              val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
              val s = c.getColumnIndex(OpenableColumns.SIZE)
              if (n >= 0 && !c.isNull(n)) name = c.getString(n)
              if (s >= 0 && !c.isNull(s)) size = c.getLong(s)
            }
          }
      } catch (_: Exception) {
        // Some providers refuse the query and still serve the stream. The copy decides.
      }
      val displayName = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment ?: "file"
      val mime = resolveMime(context.contentResolver.getType(uri), intentType, displayName)
      val state = when {
        familyOf(mime) == Family.OTHER -> State.UNSUPPORTED
        size > MAX_BYTES -> State.TOO_LARGE
        else -> State.COPYING
      }
      return ShareItem(Uuid7.next(), null, null, uri, displayName, mime, size, state)
    }

    /** The provider's type, else the intent's (when it names one type, not a family),
     *  else the file extension. Generic types lose to a specific extension: a file
     *  manager often calls an .opus voice note application/octet-stream. */
    private fun resolveMime(provider: String?, intentType: String?, name: String): String {
      val fromName = MimeTypeMap.getSingleton()
        .getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
      val candidates = listOfNotNull(provider, intentType?.takeUnless { it.endsWith("/*") }, fromName)
      return candidates.firstOrNull { familyOf(it) != Family.OTHER } ?: candidates.firstOrNull() ?: "application/octet-stream"
    }

    /** Mirrors `objectTypeForMime` in `src/lib/share-classify.ts` and the manifest's
     *  MIME list (`scripts/lib/share-manifest.test.ts` keeps those two equal). */
    fun familyOf(mime: String): Family {
      val m = mime.lowercase().substringBefore(';').trim()
      return when {
        m.startsWith("image/") -> Family.PHOTO
        m == "application/pdf" -> Family.PDF
        m.startsWith("video/") -> Family.VIDEO
        m.startsWith("audio/") || m == "application/ogg" -> Family.AUDIO
        else -> Family.OTHER
      }
    }

    private fun extensionFor(name: String, mime: String): String {
      val fromName = name.substringAfterLast('.', "").lowercase()
      if (fromName.matches(Regex("[a-z0-9]{1,8}"))) return fromName
      val fromMime = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime.lowercase())
      return fromMime?.takeIf { it.matches(Regex("[a-z0-9]{1,8}")) } ?: "bin"
    }

    private fun streamExtra(intent: Intent): Uri? =
      if (Build.VERSION.SDK_INT >= 33) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
      }

    private fun streamListExtra(intent: Intent): List<Uri> =
      if (Build.VERSION.SDK_INT >= 33) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()
      }

    /** Some apps put the files only in ClipData, which is also what carries the grant. */
    private fun clipUris(clip: ClipData?): List<Uri> =
      if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
  }
}
