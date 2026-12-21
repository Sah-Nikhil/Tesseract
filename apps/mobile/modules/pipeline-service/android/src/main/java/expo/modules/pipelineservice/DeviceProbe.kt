package expo.modules.pipelineservice

import android.app.ActivityManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.StatFs
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/**
 * One-tap AI setup (docs/plans/one-tap-ai-setup.md): the facts the speech-model ranker needs
 * that no installed Expo module exposes — the SoC (`Build.SOC_MODEL`, Android 12+), total and
 * available RAM and Android's own low-memory verdict (`ActivityManager.MemoryInfo`), free space
 * where models are stored, the thermal status, and a streaming SHA-256 for verifying a staged
 * model file without reading it into the JS heap (a 574 MB model would overflow it).
 *
 * Nothing here decides anything; `ai/setup/` does. Every reader returns a plain value or null,
 * never throws: a probe that fails must leave setup on its conservative path, not crash it.
 */
internal object DeviceProbe {
  fun hardwareProfile(context: Context): Map<String, Any?> {
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val mem = ActivityManager.MemoryInfo()
    am?.getMemoryInfo(mem)
    val socManufacturer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MANUFACTURER else null
    val socModel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MODEL else null
    return mapOf(
      "packageName" to context.packageName,
      "socManufacturer" to socManufacturer,
      "socModel" to socModel,
      "hardware" to Build.HARDWARE,
      "board" to Build.BOARD,
      "manufacturer" to Build.MANUFACTURER,
      "model" to Build.MODEL,
      "sdkInt" to Build.VERSION.SDK_INT,
      "abis" to Build.SUPPORTED_ABIS.toList(),
      "cpuCores" to Runtime.getRuntime().availableProcessors(),
      "totalMem" to (if (am != null) mem.totalMem.toDouble() else null),
      "availMem" to (if (am != null) mem.availMem.toDouble() else null),
      "lowMemory" to (am != null && mem.lowMemory),
      "threshold" to (if (am != null) mem.threshold.toDouble() else null),
      "lowRamDevice" to (am?.isLowRamDevice ?: false),
      "thermalStatus" to thermalStatus(context),
      "freeBytes" to freeBytes(context.filesDir),
    )
  }

  /** `PowerManager.THERMAL_STATUS_*` (0 none … 6 shutdown), or -1 before Android 10. */
  private fun thermalStatus(context: Context): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return -1
    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return -1
    return try {
      pm.currentThermalStatus
    } catch (_: Throwable) {
      -1
    }
  }

  private fun freeBytes(dir: File): Double? =
    try {
      StatFs(dir.absolutePath).availableBytes.toDouble()
    } catch (_: Throwable) {
      null
    }

  /** Accepts a plain path or a `file://` URI, the two forms expo-file-system hands out. */
  private fun toFile(path: String): File =
    if (path.startsWith("file:")) File(Uri.parse(path).path ?: path.removePrefix("file://")) else File(path)

  /** Lowercase hex SHA-256 of a whole file, read in 1 MiB blocks. Throws if unreadable. */
  fun sha256File(path: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(toFile(path)).use { input ->
      val buffer = ByteArray(1 shl 20)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    val bytes = digest.digest()
    val out = StringBuilder(bytes.size * 2)
    for (b in bytes) out.append(String.format("%02x", b.toInt() and 0xff))
    return out.toString()
  }

  /**
   * Moves a verified model over its final name with one `rename(2)`: atomic on the same
   * filesystem, and it replaces an existing target without ever deleting it first. A loaded
   * model keeps reading the old inode through its open handle. (expo-file-system's
   * `move(..., { overwrite: true })` deletes the destination before moving, which leaves a
   * window with no model at all — and no model if the move then fails.) Throws on failure,
   * with the destination untouched.
   */
  fun renameAtomic(from: String, to: String) {
    val src = toFile(from)
    val dst = toFile(to)
    if (src.parentFile?.canonicalPath != dst.parentFile?.canonicalPath &&
      src.parentFile?.parentFile?.canonicalPath != dst.parentFile?.canonicalPath
    ) {
      // Same filesystem is what makes rename atomic; staging is `models/.staging/`, a child of
      // the destination folder, so anything else is a caller bug.
      throw IllegalArgumentException("renameAtomic: $from and $to are not in the models folder")
    }
    android.system.Os.rename(src.absolutePath, dst.absolutePath)
  }

  /**
   * The process's memory as the lab benchmark records it: current and peak resident set
   * (`VmRSS`, `VmHWM` from /proc/self/status, in KiB), the native heap, and the system's
   * available memory. VmHWM is the only peak figure Android gives an app about itself without
   * the 5-minute rate limit of `getProcessMemoryInfo`.
   */
  fun memorySnapshot(context: Context): Map<String, Any?> {
    var rssKb: Double? = null
    var hwmKb: Double? = null
    try {
      File("/proc/self/status").forEachLine { line ->
        when {
          line.startsWith("VmRSS:") -> rssKb = kb(line)
          line.startsWith("VmHWM:") -> hwmKb = kb(line)
        }
      }
    } catch (_: Throwable) {
      // left null: the benchmark records "not available" rather than a guess
    }
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val mem = ActivityManager.MemoryInfo()
    am?.getMemoryInfo(mem)
    return mapOf(
      "vmRssKb" to rssKb,
      "vmHwmKb" to hwmKb,
      "nativeHeapBytes" to Debug.getNativeHeapAllocatedSize().toDouble(),
      "availMem" to (if (am != null) mem.availMem.toDouble() else null),
      "lowMemory" to (am != null && mem.lowMemory),
    )
  }

  private fun kb(line: String): Double? = line.substringAfter(':').trim().substringBefore(' ').toDoubleOrNull()

  /** Resets VmHWM to the current RSS (Linux `clear_refs` value 5). False when the kernel or
   *  SELinux refuses, in which case the next peak includes everything before it. */
  fun resetPeakRss(): Boolean =
    try {
      File("/proc/self/clear_refs").writeText("5")
      true
    } catch (_: Throwable) {
      false
    }

  /** v0.37 (ADR-0058, 2026-12-12): this process's pid, written down with each recording so a
   *  later launch can find the exit record of the process that was recording. */
  fun processId(): Int = android.os.Process.myPid()

  /**
   * v0.37 (ADR-0058, 2026-12-12): why the app's recent processes ended, newest first, from
   * `ActivityManager.getHistoricalProcessExitReasons` (API 30+). The recorder reads it at the
   * launch after a recording was cut off: a user exit (force-stop, swipe) discards the part,
   * anything else keeps it as an interrupted recording. Null below API 30 or when Android
   * refuses, which the caller reads as "unknown" and keeps the audio. Nothing is decided here
   * (`lib/recording-interrupt.ts` does).
   */
  fun recentExits(context: Context, max: Int): List<Map<String, Any?>>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return null
      am.getHistoricalProcessExitReasons(context.packageName, 0, max.coerceIn(1, 32)).map { info ->
        mapOf(
          "pid" to info.pid,
          "reason" to info.reason,
          "status" to info.status,
          "importance" to info.importance,
          "timestamp" to info.timestamp.toDouble(),
          "description" to info.description,
          "processName" to info.processName,
          // The token `setRecordingToken` set in that process (fix round 1): binds the record
          // to the part that process was recording, so a later process that reused the pid
          // never decides for it.
          "summary" to info.processStateSummary?.toString(Charsets.UTF_8),
        )
      }
    } catch (_: Throwable) {
      null
    }
  }

  /**
   * v0.37 fix round 1: the recording part's token as this process's state summary
   * (`ActivityManager.setProcessStateSummary`, API 30+, at most 128 bytes). Android hands it
   * back in this process's `ApplicationExitInfo`, which is how a later launch knows the exit
   * record belongs to the process that recorded that part. False below API 30 or on refusal
   * (the part is then never discarded automatically).
   */
  fun setRecordingToken(context: Context, token: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
      val bytes = token.toByteArray(Charsets.UTF_8)
      if (bytes.size > 128) return false
      am.setProcessStateSummary(bytes)
      true
    } catch (_: Throwable) {
      false
    }
  }

  /** App-specific external folder the lab pushes sample clips into with
   *  `adb push … /sdcard/Android/data/<package>/files/lab/`. No storage permission needed. */
  fun labDir(context: Context): String? =
    try {
      context.getExternalFilesDir("lab")?.also { it.mkdirs() }?.absolutePath
    } catch (_: Throwable) {
      null
    }
}
