package expo.modules.transcribecpp

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

class TranscribeCppException(code: String, message: String) : CodedException(code, message, null)

// The production transcribe.cpp module (v0.37, ADR-0056). JS side: src/ai/transcribeCpp.ts.
//
// One model at a time, process-wide: `Lifecycle` is an object, so it survives a JS reload, and
// a model loaded before one is still freed after it. Ownership, locking and when a model may
// be freed live in ModelLifecycle.kt (tested by ModelLifecycleTest). Every native call that
// can take time runs on Dispatchers.IO: a plain AsyncFunction would hold Expo's single native
// queue (expo.modules.AsyncFunctionQueue) for the whole transcription.
//
// Cancellation: JS hands each transcribe call a token and calls abort(token) when its
// AbortSignal fires. The native run polls transcribe.cpp's abort callback between chunks and
// after every decode step, and the ggml hook after every graph node, so it returns
// TRANSCRIBE_ERR_ABORTED within one node. An abort that arrives before the run starts is
// remembered and the run returns without starting. An aborted run resolves (not rejects)
// with {aborted: true, partialTranscript}, because a rejection cannot carry the partial text
// through Expo; transcribeCpp.ts turns it into a TranscribeCppAbortError.
//
// Strings cross JNI as UTF-8 byte arrays both ways (review N1): GetStringUTFChars would hand
// native code *modified* UTF-8, which mangles non-BMP characters in a path.
private object Lifecycle {
  val models =
    ModelLifecycle(
      free = { h -> TranscribeCppNative.nativeFree(h) },
      nativeAbort = { id -> if (TranscribeCppNative.loadedVariant != null) TranscribeCppNative.nativeAbort(id) },
    )
}

class TranscribeCppModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TranscribeCpp")

    // A torn-down JS context should not leave a run computing for nobody (review S1).
    OnDestroy { Lifecycle.models.abortCurrent() }

    // Facts that need no native library: what the CPU supports and what is loaded.
    Function("info") {
      mapOf(
        "supportedVariants" to TranscribeCppNative.supportedVariants(),
        "autoVariant" to TranscribeCppNative.autoVariant(),
        "loadedVariant" to TranscribeCppNative.loadedVariant,
        "loadError" to TranscribeCppNative.loadError,
        "cpuFeatures" to TranscribeCppNative.cpuFeatures.sorted(),
        "modelPath" to Lifecycle.models.modelPath,
      )
    }

    // Loads the library ("auto" variant unless one is loaded already) to report its build.
    Function("version") {
      TranscribeCppNative.ensureLoaded(null)
      String(TranscribeCppNative.nativeVersion(), Charsets.UTF_8)
    }

    AsyncFunction("load") Coroutine { modelPath: String, options: Map<String, Any?>? ->
      requirePath(modelPath, "modelPath")
      val threads = (options?.get("threads") as? Number)?.toInt() ?: 0
      val variant = TranscribeCppNative.ensureLoaded(options?.get("variant") as? String)
      val obj =
        try {
          Lifecycle.models.load(modelPath) { store ->
            withContext(Dispatchers.IO) {
              val out = LongArray(1)
              val bytes = TranscribeCppNative.nativeLoad(modelPath.utf8(), threads, out)
              // Owned before anything else can throw (JSON parsing included).
              store(out[0])
              JSONObject(String(bytes, Charsets.UTF_8))
            }
          }
        } catch (e: ModelLifecycle.Busy) {
          throw TranscribeCppException("ERR_TRANSCRIBE_CPP_BUSY", e.message ?: "busy")
        }
      if (obj.has("error")) {
        throw TranscribeCppException(codeFor(obj.optString("code"), "ERR_TRANSCRIBE_CPP_LOAD"), obj.getString("error"))
      }
      toMap(obj) + mapOf("libraryVariant" to variant, "modelPath" to modelPath)
    }

    AsyncFunction("transcribe") Coroutine { wavPath: String, options: Map<String, Any?>? ->
      requirePath(wavPath, "wavPath")
      val token = options?.get("token") as? String
        ?: throw TranscribeCppException("ERR_TRANSCRIBE_CPP_ARGS", "token is required")
      val threads = (options["threads"] as? Number)?.toInt() ?: 0
      val language = (options["language"] as? String)?.takeIf { it.isNotBlank() && it != "auto" }
      try {
        Lifecycle.models.run(
          token,
          abortedBeforeStart = { mapOf("aborted" to true, "partialTranscript" to "", "beforeStart" to true) },
        ) { handle, runId ->
          val json = withContext(Dispatchers.IO) {
            String(
              TranscribeCppNative.nativeRun(handle, wavPath.utf8(), language?.utf8(), threads, runId),
              Charsets.UTF_8,
            )
          }
          val obj = JSONObject(json)
          if (obj.optString("code") == "aborted") {
            mapOf(
              "aborted" to true,
              "partialTranscript" to obj.optString("partialTranscript", ""),
              "computeMs" to obj.optDouble("computeMs", 0.0),
              "beforeStart" to false,
            )
          } else {
            if (obj.has("error")) {
              throw TranscribeCppException(codeFor(obj.optString("code"), "ERR_TRANSCRIBE_CPP_RUN"), obj.getString("error"))
            }
            toMap(obj)
          }
        }
      } catch (e: ModelLifecycle.Busy) {
        throw TranscribeCppException("ERR_TRANSCRIBE_CPP_BUSY", e.message ?: "busy")
      } catch (e: ModelLifecycle.NotLoaded) {
        throw TranscribeCppException("ERR_TRANSCRIBE_CPP_NOT_LOADED", e.message ?: "no model is loaded")
      }
    }

    // Synchronous so an AbortSignal handler reaches native code at once, not behind the
    // async queue. Only flips an atomic; never blocks.
    Function("abort") { token: String ->
      Lifecycle.models.abort(token)
      true
    }

    // Resolves true when the model loaded before this call is freed now, false when a stuck
    // run holds it and will free it the moment it returns (the run was told to abort).
    AsyncFunction("release") Coroutine { -> Lifecycle.models.release() }
  }

  private fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)

  private fun requirePath(path: String, name: String) {
    if (path.isBlank() || path.startsWith("file://")) {
      throw TranscribeCppException("ERR_TRANSCRIBE_CPP_ARGS", "$name must be an absolute filesystem path, not '$path'")
    }
  }

  private fun codeFor(native: String, fallback: String): String =
    when (native) {
      "bad_audio" -> "ERR_TRANSCRIBE_CPP_AUDIO"
      "bad_args" -> "ERR_TRANSCRIBE_CPP_ARGS"
      "input_too_long" -> "ERR_TRANSCRIBE_CPP_TOO_LONG"
      "load_failed" -> "ERR_TRANSCRIBE_CPP_LOAD"
      else -> fallback
    }

  private fun toValue(v: Any?): Any? =
    when (v) {
      null, JSONObject.NULL -> null
      is JSONObject -> toMap(v)
      is JSONArray -> List(v.length()) { toValue(v.get(it)) }
      else -> v
    }

  private fun toMap(o: JSONObject): Map<String, Any?> = o.keys().asSequence().associateWith { toValue(o.get(it)) }
}
