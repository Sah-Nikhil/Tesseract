package expo.modules.irohtransport

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.tesseract_iroh.IrohException
import uniffi.tesseract_iroh.IrohHeader
import uniffi.tesseract_iroh.IrohPeer
import uniffi.tesseract_iroh.IrohResponse
import uniffi.tesseract_iroh.IrohRoute
import uniffi.tesseract_iroh.cancel as irohCancel
import uniffi.tesseract_iroh.downloadToFile as irohDownloadToFile
import uniffi.tesseract_iroh.generateSecretKeyHex as irohGenerateSecretKeyHex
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

/**
 * Loads `libtesseract_iroh.so` once and hands iroh's DNS reader the application
 * Context (`rust/src/jni.rs`). UniFFI's own calls go through JNA, which opens the same
 * library by name; this explicit load is only for the one JNI entry point.
 */
object IrohJni {
  @Volatile private var ready = false

  @JvmStatic external fun installContext(context: Context): Boolean

  @Synchronized
  fun ensureLoaded(context: Context) {
    if (ready) return
    System.loadLibrary("tesseract_iroh")
    if (!installContext(context.applicationContext)) {
      // Not fatal: iroh falls back to its own nameservers, it just won't follow the
      // phone's DNS. Logged so a DNS failure in the gate runs has its explanation.
      Log.w(TAG, "installContext failed; iroh DNS uses its fallback nameservers")
    }
    ready = true
  }

  val isLoaded: Boolean
    get() = ready
}

class PeerRecord : Record {
  @Field val id: String = ""
  @Field val addrs: List<String> = emptyList()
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
 * v0.32 Stage A (ADR-0055): the JS face of the Rust iroh transport.
 *
 * Every network call is a coroutine moved to `Dispatchers.IO` before it touches the
 * library, so nothing here runs on `expo.modules.AsyncFunctionQueue`, the one thread
 * every Expo async call shares (apps/mobile/CLAUDE.md, v0.31.15). The Rust side does the
 * actual work on its own runtime; file bodies stream between disk and socket there and
 * never cross this bridge.
 *
 * Failures reject with a code JS can branch on: `ERR_IROH_HANDSHAKE` (TLS refused the
 * desktop's identity, nothing was sent), `ERR_IROH_TIMEOUT`, `ERR_IROH_STALLED`,
 * `ERR_IROH_CANCELLED`, `ERR_IROH_NOT_STARTED`, `ERR_IROH_IDENTITY` (`start` got a key
 * other than the one the running endpoint has), otherwise `ERR_IROH` (including a dial
 * that found no route: also nothing sent).
 */
class IrohTransportModule : Module() {
  private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("ERR_IROH", "no React context", null)

  override fun definition() = ModuleDefinition {
    Name("IrohTransport")

    Function("isAvailable") { true }

    // The phone's identity seed, hex. Stage A keeps it in expo-secure-store (JS);
    // Stage B wraps it with a Keystore key and stops handing it to JS at all.
    AsyncFunction("generateSecretKey") Coroutine { ->
      io {
        IrohJni.ensureLoaded(context)
        irohGenerateSecretKeyHex()
      }
    }

    AsyncFunction("start") Coroutine { secretKeyHex: String, dnsNameservers: List<String> ->
      io {
        val loadStarted = System.currentTimeMillis()
        IrohJni.ensureLoaded(context)
        val loadMs = System.currentTimeMillis() - loadStarted
        val started = irohStart(secretKeyHex, dnsNameservers)
        registerNetworkCallback()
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
    Function("newRequestId") {
      if (!IrohJni.isLoaded) throw CodedException("ERR_IROH_NOT_STARTED", "the iroh library is not loaded", null)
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
      io { routeMap(irohPeerRoute(peerId)) }
    }

    // Gate A3's negative half: dial a direct socket the desktop has open right now (even
    // with a relay path open beside it) expecting another key. The answer starts with "A3 pass", "A3 FAIL" or "A3 inconclusive: <why>".
    AsyncFunction("probeWrongKey") Coroutine { peer: PeerRecord, timeoutMs: Long ->
      io {
        val outcome = irohProbeWrongKey(IrohPeer(peer.id, peer.addrs), timeoutMs)
        Log.i(TAG, "probe wrong key: $outcome")
        outcome
      }
    }

    OnDestroy {
      unregisterNetworkCallback()
    }
  }

  private suspend fun <T> io(block: suspend () -> T): T =
    try {
      withContext(Dispatchers.IO) { block() }
    } catch (e: IrohException) {
      throw coded(e)
    } catch (e: UnsatisfiedLinkError) {
      throw CodedException("ERR_IROH", "libtesseract_iroh.so did not load: ${e.message}", e)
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
      val r = io(work)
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
      is IrohException.Timeout -> "ERR_IROH_TIMEOUT"
      is IrohException.Stalled -> "ERR_IROH_STALLED"
      is IrohException.Cancelled -> "ERR_IROH_CANCELLED"
      is IrohException.NotStarted -> "ERR_IROH_NOT_STARTED"
      is IrohException.IdentityMismatch -> "ERR_IROH_IDENTITY"
      else -> "ERR_IROH"
    }
    return CodedException(code, e.message, e)
  }

  private fun peerOf(options: CallOptions) = IrohPeer(options.peer.id, options.peer.addrs)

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

  /**
   * Android does not tell native code that the default route changed (iroh 1.3's
   * `Endpoint::network_change` docs), so a Wi-Fi <-> mobile switch is forwarded from
   * here (gate A7). The first `onAvailable` after registering only reports the network
   * already in use and is skipped.
   */
  @Synchronized
  private fun registerNetworkCallback() {
    if (networkCallback != null) return
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      private var current: Network? = null
      private var addresses: String? = null

      override fun onAvailable(network: Network) {
        val previous = current
        current = network
        if (previous != null && previous != network) notify("default network changed")
      }

      override fun onLost(network: Network) {
        if (network == current) {
          current = null
          addresses = null
          notify("default network lost")
        }
      }

      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
        val now = linkProperties.linkAddresses.joinToString(",")
        val before = addresses
        addresses = now
        if (before != null && before != now) notify("addresses changed")
      }
    }
    try {
      cm.registerDefaultNetworkCallback(callback)
      networkCallback = callback
    } catch (e: Exception) {
      Log.w(TAG, "network callback not registered: ${e.message}")
    }
  }

  @Synchronized
  private fun unregisterNetworkCallback() {
    val callback = networkCallback ?: return
    networkCallback = null
    val cm = appContext.reactContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    try {
      cm?.unregisterNetworkCallback(callback)
    } catch (_: Exception) {
      // Already gone with the process.
    }
  }

  private fun notify(reason: String) {
    Log.i(TAG, "network: $reason, telling iroh")
    scope.launch {
      try {
        irohNetworkChange()
      } catch (e: Exception) {
        Log.w(TAG, "network_change failed: ${e.message}")
      }
    }
  }
}
