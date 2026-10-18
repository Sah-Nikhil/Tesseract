package expo.modules.irohtransport

import android.content.Context
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import uniffi.tesseract_iroh.IrohException
import uniffi.tesseract_iroh.IrohHeader
import uniffi.tesseract_iroh.IrohPeer
import uniffi.tesseract_iroh.IrohResponse
import uniffi.tesseract_iroh.IrohRoute
import uniffi.tesseract_iroh.cancel as irohCancel
import uniffi.tesseract_iroh.downloadToFile as irohDownloadToFile
import uniffi.tesseract_iroh.networkChange as irohNetworkChange
import uniffi.tesseract_iroh.nextRequestId as irohNextRequestId
import uniffi.tesseract_iroh.peerRoute as irohPeerRoute
import uniffi.tesseract_iroh.probeWrongKey as irohProbeWrongKey
import uniffi.tesseract_iroh.request as irohRequest
import uniffi.tesseract_iroh.start as irohStart
import uniffi.tesseract_iroh.status as irohStatus
import uniffi.tesseract_iroh.uploadFromFile as irohUploadFromFile

/** `adb logcat -s TesseractIroh TesseractShare` shows these next to the sync trace. */
private const val TAG = "TesseractIroh"

class PeerRecord : Record {
  @Field val id: String = ""
  @Field val addrs: List<String> = emptyList()
  /** The desktop's home relay from the stored pairing (QR v2 `relayUrl`), or null. */
  @Field val relayUrl: String? = null
}

/** One call's arguments. `filePath` is the upload source or the download destination
 *  (a plain path or a `file://` URI). */
class CallOptions : Record {
  @Field val requestId: Long = 0
  @Field val peer: PeerRecord = PeerRecord()
  @Field val method: String = "GET"
  @Field val path: String = "/"
  @Field val headers: Map<String, String> = emptyMap()
  @Field val body: String? = null
  @Field val filePath: String? = null
  @Field val timeoutMs: Long? = null
}

/**
 * v0.32 (ADR-0055): the JS face of the Rust iroh transport.
 *
 * Every call that needs the network starts the process's endpoint on demand (plan D10):
 * `IrohRuntime` loads the library and hands it the Device Key (plan D9) once per
 * process, and Rust binds the endpoint the first time a call needs it and closes it
 * after 5 minutes idle. `start` only does that early. The Device Key never crosses into
 * JS; `deviceKey` returns its public id and short code.
 *
 * Every network call is a coroutine moved to `Dispatchers.IO` before it touches the
 * library or the Keystore, so nothing here runs on `expo.modules.AsyncFunctionQueue`,
 * the one thread every Expo async call shares (apps/mobile/CLAUDE.md, v0.31.15). The
 * Rust side does the actual work on its own runtime; file bodies stream between disk
 * and socket there and never cross this bridge.
 *
 * Failures reject with a code JS can branch on (`index.ts` `IROH_ERRORS`):
 * `ERR_IROH_HANDSHAKE` (the desktop could not be reached; nothing was sent),
 * `ERR_IROH_WRONG_KEY` (the peer at a desktop address holds another key; nothing was
 * sent), `ERR_IROH_NOT_PAIRED` (the desktop refused this phone's key, like a 401),
 * `ERR_IROH_TIMEOUT`, `ERR_IROH_STALLED`, `ERR_IROH_CANCELLED`, `ERR_IROH_NOT_STARTED`,
 * otherwise `ERR_IROH`.
 */
class IrohTransportModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext
      ?: throw CodedException("ERR_IROH", "no React context", null)

  override fun definition() = ModuleDefinition {
    Name("IrohTransport")

    Function("isAvailable") { true }

    // The Device Key's public half. Creates the key on the first call (D9).
    AsyncFunction("deviceKey") Coroutine { ->
      io {
        val identity = IrohRuntime.ensureConfigured(context)
        mapOf("endpointId" to identity.endpointId, "shortCode" to identity.shortCode)
      }
    }

    // Optional warm-up: bind the endpoint now. An empty list keeps the DNS servers
    // already set (at first: the system resolver).
    AsyncFunction("start") Coroutine { dnsNameservers: List<String> ->
      io {
        val loadStarted = System.currentTimeMillis()
        IrohRuntime.ensureConfigured(context, dnsNameservers.takeIf { it.isNotEmpty() })
        val loadMs = System.currentTimeMillis() - loadStarted
        val started = irohStart()
        Log.i(
          TAG,
          "start: node ${started.nodeId} load ${loadMs} ms bind ${started.bindMs} ms" +
            if (started.alreadyRunning) " (already running)" else ""
        )
        mapOf(
          "nodeId" to started.nodeId,
          "bindMs" to started.bindMs,
          "loadMs" to loadMs,
          "alreadyRunning" to started.alreadyRunning
        )
      }
    }

    Function("status") {
      val result: Map<String, Any?> = if (!IrohJni.isLoaded) {
        mapOf("running" to false)
      } else {
        val s = irohStatus()
        mapOf(
          "running" to s.running,
          "nodeId" to s.nodeId,
          "homeRelay" to s.homeRelay,
          "directAddrs" to s.directAddrs
        )
      }
      result
    }

    AsyncFunction("request") Coroutine { options: CallOptions ->
      call(options, "request") {
        irohRequest(
          options.requestId,
          peerOf(options),
          options.method,
          options.path,
          headersOf(options),
          options.body,
          options.timeoutMs
        )
      }
    }

    AsyncFunction("uploadFromFile") Coroutine { options: CallOptions ->
      val source = plainPath(options.filePath)
      call(options, "upload") {
        irohUploadFromFile(
          options.requestId,
          peerOf(options),
          options.method,
          options.path,
          headersOf(options),
          source,
          options.timeoutMs
        )
      }
    }

    AsyncFunction("downloadToFile") Coroutine { options: CallOptions ->
      val dest = plainPath(options.filePath)
      call(options, "download") {
        irohDownloadToFile(
          options.requestId,
          peerOf(options),
          options.path,
          headersOf(options),
          dest,
          options.timeoutMs
        )
      }
    }

    // A process-unique id for the next call (Rust counts, not JS: a reloaded JS runtime
    // would start again at 1 while calls from before the reload are still running).
    // Synchronous, so JS holds the id before the call starts and can cancel it at once.
    // The first one loads the library (once per process) on the calling thread.
    Function("newRequestId") {
      try {
        IrohJni.ensureLoaded(context)
      } catch (e: UnsatisfiedLinkError) {
        throw CodedException("ERR_IROH", "libtesseract_iroh.so did not load: ${e.message}", e)
      }
      irohNextRequestId()
    }

    // Synchronous on purpose: an abort must not queue behind other Expo calls. Rust
    // remembers a cancel for a call that has not reached it yet, so this is never lost.
    Function("cancel") { requestId: Long ->
      if (!IrohJni.isLoaded) false else irohCancel(requestId)
    }

    AsyncFunction("networkChange") Coroutine { ->
      io {
        if (IrohJni.isLoaded) {
          irohNetworkChange()
        }
      }
    }

    AsyncFunction("peerRoute") Coroutine { peerId: String ->
      io {
        IrohJni.ensureLoaded(context)
        routeMap(irohPeerRoute(peerId))
      }
    }

    // Gate A3's negative half, kept as a diagnostic: dial a direct socket the desktop has
    // open right now expecting another key. The answer starts with "A3 pass", "A3 FAIL"
    // or "A3 inconclusive: <why>".
    AsyncFunction("probeWrongKey") Coroutine { peer: PeerRecord, timeoutMs: Long ->
      io {
        IrohRuntime.ensureConfigured(context)
        val outcome = irohProbeWrongKey(IrohPeer(peer.id, peer.addrs, peer.relayUrl), timeoutMs)
        Log.i(TAG, "probe wrong key: $outcome")
        outcome
      }
    }
  }

  private suspend fun <T> io(block: suspend () -> T): T =
    try {
      withContext(Dispatchers.IO) { block() }
    } catch (e: CancellationException) {
      throw e
    } catch (e: CodedException) {
      throw e
    } catch (e: IrohException) {
      throw coded(e)
    } catch (e: UnsatisfiedLinkError) {
      throw CodedException("ERR_IROH", "libtesseract_iroh.so did not load: ${e.message}", e)
    } catch (e: Exception) {
      // The Keystore or the key file (DeviceKeyStore), most likely.
      throw CodedException("ERR_IROH", "${e.javaClass.simpleName}: ${e.message}", e)
    }

  /** One logged exchange. The log line is the gate evidence: peer, path, status, bytes,
   *  time, and how many bytes went over direct paths and through the relay while it ran
   *  (the label after `via` is built from those counts in Rust; its direct side lists the
   *  desktop's direct candidates, not the one socket that carried the bytes). `shared` is
   *  how many other exchanges overlapped it: the counts are the endpoint's, so they
   *  include those. `#N` is the exchange's number in this process, repeated on its
   *  `paths:` line (transfers of 1 MB or more) and its `candidates:` line (the first
   *  exchange and every change of kind or candidate set). */
  private suspend fun call(
    options: CallOptions,
    label: String,
    work: suspend () -> IrohResponse
  ): Map<String, Any?> {
    val peer = options.peer.id.take(10)
    val what = "$label ${options.method} ${options.path.substringBefore('?')}"
    val started = System.currentTimeMillis()
    return try {
      val r = io {
        IrohRuntime.ensureConfigured(context)
        work()
      }
      val route = r.route
      Log.i(
        TAG,
        "$what -> ${r.status} ${r.bytes} B in ${r.elapsedMs} ms via ${route.label}" +
          " rtt ${route.rttMs?.let { "%.0f".format(it) } ?: "?"} ms peer $peer…" +
          " bytes direct=${route.directBytes ?: "?"} relay=${route.relayBytes ?: "?"} shared=${route.shared ?: "?"}" +
          " #${route.seq ?: "?"}"
      )
      route.pathsLine?.let { Log.i(TAG, "paths: $it") }
      route.candidatesLine?.let { Log.i(TAG, "candidates: $it") }
      mapOf(
        "status" to r.status,
        "headers" to r.headers.map { listOf(it.name, it.value) },
        "body" to r.body,
        "bytes" to r.bytes,
        "elapsedMs" to r.elapsedMs,
        "route" to routeMap(route)
      )
    } catch (e: CodedException) {
      Log.i(TAG, "$what failed after ${System.currentTimeMillis() - started} ms peer $peer…: ${e.code} ${e.message}")
      throw e
    }
  }

  private fun routeMap(r: IrohRoute): Map<String, Any?> =
    mapOf(
      "kind" to r.kind,
      "addr" to r.addr,
      "rttMs" to r.rttMs,
      "label" to r.label,
      "directBytes" to r.directBytes,
      "relayBytes" to r.relayBytes,
      "shared" to r.shared,
      "seq" to r.seq
    )

  private fun coded(e: IrohException): CodedException {
    val code = when (e) {
      is IrohException.Handshake -> "ERR_IROH_HANDSHAKE"
      is IrohException.WrongKey -> "ERR_IROH_WRONG_KEY"
      is IrohException.NotPaired -> "ERR_IROH_NOT_PAIRED"
      is IrohException.Timeout -> "ERR_IROH_TIMEOUT"
      is IrohException.Stalled -> "ERR_IROH_STALLED"
      is IrohException.Cancelled -> "ERR_IROH_CANCELLED"
      is IrohException.NotStarted -> "ERR_IROH_NOT_STARTED"
      else -> "ERR_IROH"
    }
    return CodedException(code, e.message, e)
  }

  private fun peerOf(options: CallOptions) =
    IrohPeer(options.peer.id, options.peer.addrs, options.peer.relayUrl)

  private fun headersOf(options: CallOptions) =
    options.headers.map { (name, value) -> IrohHeader(name, value) }

  /** expo-file-system hands JS `file:///…` URIs; Rust wants a filesystem path. */
  private fun plainPath(raw: String?): String {
    val value = raw ?: throw CodedException("ERR_IROH", "filePath is required", null)
    return if (value.startsWith("file://")) {
      android.net.Uri.parse(value).path ?: value.removePrefix("file://")
    } else {
      value
    }
  }
}
