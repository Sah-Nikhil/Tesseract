package expo.modules.shareintent

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Outline
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.text.InputType
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.view.animation.DecelerateInterpolator
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * v0.31 (ADR-0048, D1): what Android's share sheet opens. A native sheet over the sharing
 * app (a preview of each item, a comment field for links, Save, Cancel and Open in
 * Tesseract), drawn without starting React Native and without opening the database.
 *
 * Save writes each item to [ShareSpool]. With the "Right away" setting it then starts
 * [ShareDrainTaskService] before finishing, which is the only moment the start is legal.
 *
 * Files are copied **the moment the sheet opens**, not on Save: a `content://` grant from
 * another app lasts only while this Activity lives. Cancel, Back and a tap on the scrim
 * delete whatever was copied.
 */
class ShareActivity : Activity() {
  private val items = mutableListOf<ShareItem>()
  private val copier = Executors.newSingleThreadExecutor()

  @Volatile private var cancelled = false
  private var saved = false
  private var closing = false
  private var createdAt = 0L

  private lateinit var ui: Colors
  private lateinit var scrim: View
  private lateinit var sheet: LinearLayout
  private lateinit var saveButton: TextView
  private lateinit var openButton: TextView
  private var commentField: EditText? = null

  private val regular by lazy { font("Switzer-Regular.ttf", Typeface.NORMAL) }
  private val medium by lazy { font("Switzer-Medium.ttf", Typeface.NORMAL) }
  private val semibold by lazy { font("Switzer-Semibold.ttf", Typeface.BOLD) }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    createdAt = SystemClock.elapsedRealtime()
    // Large when the process was already alive (the app open or cached); small on a cold
    // start, where it is the cost of the process plus Application.onCreate.
    Log.i(TAG, "share: onCreate ${createdAt - Process.getStartElapsedRealtime()} ms after process start")

    items += try {
      ShareItem.parse(this, intent)
    } catch (e: Exception) {
      Log.e(TAG, "share: could not read the intent", e)
      emptyList()
    }
    if (items.isEmpty()) {
      Toast.makeText(this, "Nothing Tesseract can save here", Toast.LENGTH_SHORT).show()
      finish()
      return
    }

    ui = Colors(this)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    // The gesture bar's strip is the sheet's colour, never black: on the phone it drew a
    // black band under the white sheet in light mode (2026-09-28). The colour only applies
    // while the window draws its own bar backgrounds, which the legacy Translucent theme
    // leaves off (so the first fix, the colour alone, still showed black). Where Android
    // enforces edge to edge the colour does nothing and the sheet itself fills the strip
    // (the insets listener pads it).
    window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
    @Suppress("DEPRECATION")
    window.navigationBarColor = ui.surface
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightNavigationBars = !night

    val root = buildSheet()
    setContentView(root)
    root.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        root.viewTreeObserver.removeOnPreDrawListener(this)
        Log.i(TAG, "share: sheet drawn ${SystemClock.elapsedRealtime() - createdAt} ms after onCreate (${items.size} item(s))")
        animateIn()
        return true
      }
    })

    for (item in items) if (item.state == ShareItem.State.COPYING) copier.execute { copy(item) }
    refreshActions()
  }

  override fun onDestroy() {
    cancelled = true
    copier.shutdownNow()
    if (!saved) discardAll()
    super.onDestroy()
  }

  @Deprecated("The app opts out of predictive back (enableOnBackInvokedCallback=false).")
  override fun onBackPressed() {
    cancel()
  }

  // --- the copy ---------------------------------------------------------------

  // v0.31.13: the byte copy itself is `SpoolCopy`, shared with the Attach button's
  // picker (`FilePick`); what a stopped copy means for the sheet stays here.
  /** v0.31.19: bytes this sheet has already spooled, i.e. the items it has kept. */
  private fun spooledBytes(): Long = items.filter { it.state == ShareItem.State.READY }.sumOf { it.copied }

  private fun copy(item: ShareItem) {
    if (cancelled) return
    try {
      // v0.31.19: what is left of the batch, re-read per chunk. `capBatch` could only
      // count the sizes the sending app declared, and it may declare none.
      val budget = { ShareItem.MAX_TOTAL_BYTES - spooledBytes() }
      when (SpoolCopy.copy(this, item, { cancelled }, budget) { onUi { render(item) } }) {
        SpoolCopy.Outcome.CANCELLED -> return
        // A sending app that did not say how big the file is finds out here.
        SpoolCopy.Outcome.TOO_LARGE -> {
          item.state = ShareItem.State.TOO_LARGE
          ShareSpool.remove(this, item.id)
        }
        SpoolCopy.Outcome.BATCH_FULL -> {
          item.state = ShareItem.State.SKIPPED
          ShareSpool.remove(this, item.id)
        }
        SpoolCopy.Outcome.DONE -> {
          item.state = ShareItem.State.READY
          if (item.family == ShareItem.Family.PHOTO) item.thumbnail = thumbnail(SpoolCopy.payloadFile(this, item))
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "share: copy failed for ${item.id}", e)
      item.state = ShareItem.State.FAILED
      ShareSpool.remove(this, item.id)
    }
    onUi {
      render(item)
      refreshActions()
    }
  }

  private fun thumbnail(file: File): Bitmap? {
    val target = dp(44) * 3
    return try {
      if (Build.VERSION.SDK_INT >= 28) {
        // ImageDecoder applies EXIF orientation, so a portrait photo is not shown lying
        // on its side.
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
          val shortSide = minOf(info.size.width, info.size.height)
          if (shortSide > target) {
            val f = shortSide.toFloat() / target
            decoder.setTargetSize(max(1, (info.size.width / f).roundToInt()), max(1, (info.size.height / f).roundToInt()))
          }
        }
      } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (minOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= target) sample *= 2
        BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
      }
    } catch (e: Exception) {
      null
    }
  }

  // --- Save / Cancel ----------------------------------------------------------

  private fun save(openApp: Boolean) {
    if (saved || closing) return
    val ready = items.filter { it.state == ShareItem.State.READY }
    if (ready.isEmpty() || items.any { it.state == ShareItem.State.COPYING }) return

    val comment = commentField?.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    val source = referrer?.takeIf { it.scheme == "android-app" }?.host
    val sharedText = intent?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    val now = System.currentTimeMillis()
    try {
      ready.forEachIndexed { i, item ->
        // One millisecond apart, so the Stream shows a multi-item share in the order it
        // was shared.
        ShareSpool.commit(this, item.id, entryFor(item, now + i, comment, source, sharedText))
      }
    } catch (e: Exception) {
      Log.e(TAG, "share: could not save", e)
      Toast.makeText(this, "Couldn't save to Tesseract", Toast.LENGTH_SHORT).show()
      return
    }
    saved = true
    items.filter { it.state != ShareItem.State.READY }.forEach { ShareSpool.remove(this, it.id) }
    Log.i(TAG, "share: saved ${ready.size} item(s)")

    if (openApp) {
      // The app drains the spool itself on the way in, so no headless task is needed.
      try {
        startActivity(
          Intent(Intent.ACTION_VIEW, Uri.parse("tesseract://share/${ready.first().id}"))
            .setPackage(packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      } catch (e: Exception) {
        Log.w(TAG, "share: could not open the app", e)
      }
    } else if (ShareSettings.mode(this) == ShareSettings.MODE_BACKGROUND) {
      val started = ShareDrainTaskService.start(this, "share")
      Log.i(TAG, "share: drain service started=$started")
    }

    val what = if (ready.size == 1) "Saved to Tesseract" else "Saved ${ready.size} items to Tesseract"
    Toast.makeText(this, what, Toast.LENGTH_SHORT).show()
    close()
  }

  private fun entryFor(item: ShareItem, sharedAt: Long, comment: String?, source: String?, sharedText: String?): JSONObject {
    val entry = JSONObject()
      .put("v", ShareSpool.FORMAT_VERSION)
      .put("id", item.id)
      .put("sharedAt", sharedAt)
    source?.let { entry.put("sourcePackage", it) }
    if (item.isText) {
      entry.put("kind", "text").put("text", item.text)
      item.subject?.let { entry.put("subject", it) }
      if (item.link != null && comment != null) entry.put("comment", comment)
    } else {
      entry.put("kind", "file").put("file", ShareSpool.fileJson(item))
      // Text the sending app sent beside the file. Kept, not yet used (v0.31 plan).
      sharedText?.let { entry.put("text", it) }
    }
    return entry
  }

  private fun cancel() {
    if (closing) return
    cancelled = true
    discardAll()
    close()
  }

  private fun discardAll() {
    for (item in items) ShareSpool.remove(this, item.id)
  }

  private fun close() {
    if (closing) return
    closing = true
    commentField?.let { field ->
      (getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager)?.hideSoftInputFromWindow(field.windowToken, 0)
    }
    val distance = if (sheet.height > 0) sheet.height.toFloat() else dp(400).toFloat()
    scrim.animate().alpha(0f).setDuration(160).start()
    sheet.animate()
      .translationY(distance)
      .setDuration(180)
      .withEndAction {
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
      }
      .start()
  }

  // --- the sheet --------------------------------------------------------------

  private fun buildSheet(): View {
    val root = FrameLayout(this)

    scrim = View(this).apply {
      setBackgroundColor(ui.overlay)
      alpha = 0f
      setOnClickListener { cancel() }
      contentDescription = "Cancel"
    }
    root.addView(scrim, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

    val radius = dp(28).toFloat()
    sheet = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      isClickable = true // a tap on the sheet must not reach the scrim
      background = GradientDrawable().apply {
        setColor(ui.surface)
        cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
      }
      setPadding(dp(20), dp(10), dp(20), dp(16))
    }

    sheet.addView(
      View(this).apply { background = rounded(ui.input, dp(2)) },
      LinearLayout.LayoutParams(dp(36), dp(4)).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        bottomMargin = dp(14)
      },
    )
    sheet.addView(label("Save to Tesseract", 18f, semibold, ui.foreground))
    sheet.addView(
      label(summary(), 13f, regular, ui.mutedForeground),
      LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        topMargin = dp(2)
        bottomMargin = dp(14)
      },
    )

    val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    items.forEach { list.addView(row(it)) }
    val maxListHeight = (resources.displayMetrics.heightPixels * 0.45f).roundToInt()
    val scroll = object : ScrollView(this) {
      override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(maxListHeight, MeasureSpec.AT_MOST))
      }
    }
    scroll.isVerticalScrollBarEnabled = false
    scroll.addView(list)
    sheet.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

    if (items.any { it.link != null }) {
      val field = EditText(this).apply {
        hint = "Add a note (optional)"
        setHintTextColor(ui.mutedForeground)
        setTextColor(ui.foreground)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        typeface = regular
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        maxLines = 4
        includeFontPadding = false
        background = rounded(ui.accent, dp(12)).apply { setStroke(dp(1), ui.input) }
        setPadding(dp(14), dp(12), dp(14), dp(12))
        if (Build.VERSION.SDK_INT >= 29) textCursorDrawable = rounded(ui.primary, 0).apply { setSize(dp(2), dp(20)) }
      }
      commentField = field
      sheet.addView(field, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(4) })
    }

    val actions = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    actions.addView(
      label("Cancel", 15f, medium, ui.mutedForeground).apply {
        setPadding(dp(4), dp(12), dp(16), dp(12))
        setOnClickListener { cancel() }
      },
    )
    actions.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
    saveButton = label("Save", 15f, semibold, ui.secondaryForeground).apply {
      gravity = Gravity.CENTER
      minWidth = dp(96)
      background = rounded(ui.secondary, dp(22))
      setPadding(dp(24), dp(12), dp(24), dp(12))
      setOnClickListener { save(openApp = false) }
    }
    actions.addView(saveButton)
    sheet.addView(actions, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(16) })

    openButton = label("Open in Tesseract", 14f, medium, ui.accentText).apply {
      gravity = Gravity.CENTER
      setPadding(0, dp(14), 0, dp(4))
      setOnClickListener { save(openApp = true) }
    }
    sheet.addView(openButton, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

    sheet.translationY = dp(600).toFloat()
    root.addView(sheet, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM))

    // Edge to edge: the sheet pads itself above the navigation bar, and above the
    // keyboard while the comment field has it.
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val bottom = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()).bottom
      sheet.setPadding(dp(20), dp(10), dp(20), dp(16) + bottom)
      WindowInsetsCompat.CONSUMED
    }
    return root
  }

  private fun row(item: ShareItem): View {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = rounded(ui.accent, dp(14))
      setPadding(dp(12), dp(12), dp(12), dp(12))
    }

    val tileSize = dp(44)
    item.tile = FrameLayout(this).apply {
      background = rounded(ui.secondary, dp(10))
      outlineProvider = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
          outline.setRoundRect(0, 0, view.width, view.height, dp(10).toFloat())
        }
      }
      clipToOutline = true
    }
    item.badgeView = label(item.family.badge, 10f, semibold, ui.secondaryForeground).apply {
      gravity = Gravity.CENTER
      letterSpacing = 0.04f
    }
    item.tile.addView(item.badgeView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    item.thumbView = ImageView(this).apply {
      scaleType = ImageView.ScaleType.CENTER_CROP
      visibility = View.GONE
    }
    item.tile.addView(item.thumbView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    row.addView(item.tile, LinearLayout.LayoutParams(tileSize, tileSize))

    val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    item.titleView = label("", 15f, medium, ui.foreground).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    item.detailView = label("", 13f, regular, ui.mutedForeground).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }
    texts.addView(item.titleView)
    texts.addView(item.detailView, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(2) })
    row.addView(texts, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(12) })

    render(item)
    return FrameLayout(this).apply {
      addView(row)
      setPadding(0, 0, 0, dp(8))
    }
  }

  private fun render(item: ShareItem) {
    if (!::ui.isInitialized) return
    val text = item.text.orEmpty()
    var error = false
    when {
      item.family == ShareItem.Family.LINK -> {
        val link = item.link.orEmpty()
        item.titleView.text = Uri.parse(link).host?.removePrefix("www.") ?: link
        item.detailView.text = text
      }
      item.isText -> {
        val lines = text.lines()
        item.titleView.text = lines.first()
        item.detailView.text = lines.drop(1).joinToString(" ").trim()
      }
      else -> {
        item.titleView.text = item.name
        item.detailView.text = when (item.state) {
          ShareItem.State.COPYING ->
            if (item.declaredBytes > 0) {
              "Copying… ${(item.copied * 100 / item.declaredBytes).coerceIn(0, 99)}%"
            } else {
              "Copying… ${bytes(item.copied)}"
            }
          ShareItem.State.READY ->
            bytes(item.copied) + if (item.family == ShareItem.Family.AUDIO) " · transcribed after saving" else ""
          ShareItem.State.TOO_LARGE -> {
            error = true
            val size = if (item.declaredBytes > 0) bytes(item.declaredBytes) else "Over ${bytes(ShareItem.MAX_BYTES)}"
            "Too large: $size. The limit is ${bytes(ShareItem.MAX_BYTES)}."
          }
          ShareItem.State.FAILED -> {
            error = true
            "Couldn't read this file."
          }
          ShareItem.State.UNSUPPORTED -> {
            error = true
            "Tesseract can't store this kind of file."
          }
          ShareItem.State.SKIPPED -> {
            error = true
            "Not saved: one share takes ${ShareItem.MAX_ITEMS} files and ${bytes(ShareItem.MAX_TOTAL_BYTES)} at most."
          }
        }
      }
    }
    item.detailView.visibility = if (item.detailView.text.isNullOrEmpty()) View.GONE else View.VISIBLE
    item.detailView.setTextColor(if (error) ui.destructive else ui.mutedForeground)
    item.thumbnail?.let {
      item.thumbView.setImageBitmap(it)
      item.thumbView.visibility = View.VISIBLE
    }
  }

  private fun refreshActions() {
    if (!::saveButton.isInitialized) return
    val copying = items.any { it.state == ShareItem.State.COPYING }
    val ready = items.count { it.state == ShareItem.State.READY }
    val enabled = ready > 0 && !copying
    saveButton.text = if (copying) "Copying…" else "Save"
    saveButton.isEnabled = enabled
    saveButton.alpha = if (enabled) 1f else 0.45f
    openButton.isEnabled = enabled
    openButton.alpha = if (enabled) 1f else 0.45f
  }

  private fun summary(): String {
    val families = items.map { it.family }.distinct()
    val n = items.size
    if (families.size != 1) return "$n items"
    return when (families.single()) {
      ShareItem.Family.LINK -> "Link"
      ShareItem.Family.TEXT -> "Note"
      ShareItem.Family.PHOTO -> if (n == 1) "Photo" else "$n photos"
      ShareItem.Family.PDF -> if (n == 1) "PDF" else "$n PDFs"
      ShareItem.Family.VIDEO -> if (n == 1) "Video" else "$n videos"
      ShareItem.Family.AUDIO -> if (n == 1) "Voice note" else "$n voice notes"
      ShareItem.Family.OTHER -> if (n == 1) "File" else "$n files"
    }
  }

  private fun animateIn() {
    scrim.animate().alpha(1f).setDuration(200).start()
    sheet.translationY = sheet.height.toFloat().takeIf { it > 0 } ?: dp(600).toFloat()
    sheet.animate().translationY(0f).setDuration(240).setInterpolator(DecelerateInterpolator(2f)).start()
  }

  // --- small helpers ----------------------------------------------------------

  private fun onUi(block: () -> Unit) = runOnUiThread { if (!isDestroyed) block() }

  private fun label(text: String, sp: Float, face: Typeface, color: Int) = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
    typeface = face
    setTextColor(color)
    includeFontPadding = false
  }

  private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = radius.toFloat()
  }

  private fun font(asset: String, fallbackStyle: Int): Typeface =
    try {
      Typeface.createFromAsset(assets, asset)
    } catch (_: Exception) {
      Typeface.defaultFromStyle(fallbackStyle)
    }

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).roundToInt()

  /** "574 MB" / "1.8 GB", decimal, as Settings writes them. */
  private fun bytes(n: Long): String = when {
    n >= 1_000_000_000 -> String.format(Locale.US, "%.1f GB", n / 1e9)
    n >= 1_000_000 -> "${(n / 1e6).roundToInt()} MB"
    n >= 1_000 -> "${(n / 1e3).roundToInt()} KB"
    else -> "$n B"
  }

  /** Every colour the sheet draws with, from the generated `tesseract_tokens.xml`
   *  (`bun run tokens`). `values-night` switches them with the phone's dark mode. */
  private class Colors(activity: Activity) {
    val overlay = activity.getColor(R.color.tesseract_overlay)
    val surface = activity.getColor(R.color.tesseract_surface_floating)
    val foreground = activity.getColor(R.color.tesseract_foreground)
    val mutedForeground = activity.getColor(R.color.tesseract_muted_foreground)
    val accent = activity.getColor(R.color.tesseract_accent)
    val input = activity.getColor(R.color.tesseract_input)
    val primary = activity.getColor(R.color.tesseract_primary)
    val secondary = activity.getColor(R.color.tesseract_secondary)
    val secondaryForeground = activity.getColor(R.color.tesseract_secondary_foreground)
    val accentText = activity.getColor(R.color.tesseract_accent_text)
    val destructive = activity.getColor(R.color.tesseract_destructive)
  }
}
