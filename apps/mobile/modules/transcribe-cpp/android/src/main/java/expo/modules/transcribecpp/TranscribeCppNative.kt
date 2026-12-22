package expo.modules.transcribecpp

import android.util.Log
import java.io.File

// Picks and loads one CPU variant of libtranscribecpp*.so (see ../../../../../../CMakeLists.txt)
// and holds its JNI entry points. Every variant exports the same symbols, so exactly one
// may be loaded per process: the first load decides, and a later request for another
// variant is refused rather than silently ignored (a speed run would otherwise measure
// the wrong build).
internal object TranscribeCppNative {
  private const val TAG = "TranscribeCpp"

  /** Variant name -> library name. Keep in step with TCPP_VARIANTS in CMakeLists.txt. */
  val VARIANTS: Map<String, String> =
    linkedMapOf(
      "armv8" to "transcribecpp",
      "dotprod" to "transcribecpp_v82_dotprod",
    )

  /** The loaded variant, or null before the first successful load. */
  @Volatile
  var loadedVariant: String? = null
    private set

  /** Why the last load attempt failed, if it did. */
  @Volatile
  var loadError: String? = null
    private set

  /**
   * CPU features every core reports in /proc/cpuinfo. A feature counts only when it is on
   * every "Features" line: on a big.LITTLE chip a feature only the big cores have would
   * crash the moment the scheduler moved a thread to a little core.
   */
  val cpuFeatures: Set<String> by lazy {
    try {
      val lines = File("/proc/cpuinfo").readLines().filter { it.trimStart().startsWith("Features") }
      lines
        .map { line -> line.substringAfter(':').trim().split(Regex("\\s+")).toSet() }
        .reduceOrNull { acc, s -> acc intersect s }
        ?: emptySet()
    } catch (t: Throwable) {
      emptySet()
    }
  }

  private fun hasFp16(): Boolean = "fphp" in cpuFeatures && "asimdhp" in cpuFeatures

  /** Variants this CPU can run, safest first. */
  fun supportedVariants(): List<String> {
    val out = mutableListOf("armv8")
    if (hasFp16() && "asimddp" in cpuFeatures) out += "dotprod"
    return out
  }

  /**
   * "auto" picks dotprod when the CPU has it, else armv8. There is no i8mm build: it was
   * slower than dotprod on a phone (2026-12-10, see CMakeLists.txt).
   */
  fun autoVariant(): String = if ("dotprod" in supportedVariants()) "dotprod" else "armv8"

  /** Loads the requested variant (or "auto"); returns the variant now loaded. */
  @Synchronized
  fun ensureLoaded(requested: String?): String {
    val want = if (requested.isNullOrBlank() || requested == "auto") null else requested
    loadedVariant?.let { have ->
      if (want != null && want != have) {
        throw TranscribeCppException(
          "ERR_TRANSCRIBE_CPP_VARIANT",
          "variant '$have' is already loaded in this process; '$want' needs an app restart",
        )
      }
      return have
    }
    if (want != null && want !in VARIANTS) {
      throw TranscribeCppException("ERR_TRANSCRIBE_CPP_VARIANT", "unknown variant '$want'")
    }
    if (want != null && want !in supportedVariants()) {
      throw TranscribeCppException(
        "ERR_TRANSCRIBE_CPP_VARIANT",
        "this CPU cannot run variant '$want' (supported: ${supportedVariants().joinToString()})",
      )
    }
    var variant = want ?: autoVariant()
    try {
      System.loadLibrary(VARIANTS.getValue(variant))
    } catch (t: Throwable) {
      var error = "lib${VARIANTS.getValue(variant)}.so failed to load: $t"
      // "auto" falls back to the armv8 floor rather than leaving the runtime unavailable
      // over one variant's packaging problem (review N2). An explicit request does not.
      val fellBack =
        want == null && variant != "armv8" &&
          try {
            System.loadLibrary(VARIANTS.getValue("armv8"))
            true
          } catch (t2: Throwable) {
            error += "; armv8 fallback also failed: $t2"
            false
          }
      Log.w(TAG, error)
      if (!fellBack) {
        loadError = error
        throw TranscribeCppException("ERR_TRANSCRIBE_CPP_UNAVAILABLE", error)
      }
      variant = "armv8"
    }
    loadError = null
    loadedVariant = variant
    Log.i(TAG, "loaded variant $variant; cpu features: ${cpuFeatures.sorted().joinToString(" ")}")
    return variant
  }

  external fun nativeVersion(): ByteArray

  // Paths and language cross as UTF-8 bytes (TranscribeCppModule.kt explains why).
  external fun nativeLoad(model: ByteArray, threads: Int, out: LongArray): ByteArray

  external fun nativeRun(handle: Long, wav: ByteArray, language: ByteArray?, threads: Int, runId: Long): ByteArray

  external fun nativeAbort(runId: Long)

  external fun nativeFree(handle: Long)
}
