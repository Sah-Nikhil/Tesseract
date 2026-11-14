package expo.modules.irohtransport

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import uniffi.tesseract_iroh.IrohIdentity
import uniffi.tesseract_iroh.configure as irohConfigure
import uniffi.tesseract_iroh.networkChange as irohNetworkChange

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
      // phone's DNS. Logged so a DNS failure has its explanation.
      Log.w(TAG, "installContext failed; iroh DNS uses its fallback nameservers")
    }
    ready = true
  }

  val isLoaded: Boolean
    get() = ready
}

/**
 * v0.32 plan D10: the one iroh endpoint per process, as Kotlin sees it.
 *
 * The endpoint itself lives in the Rust library (bound by the first call that needs it,
 * closed after 5 minutes with nothing running). This object does the Kotlin half once
 * per process, for every caller alike: the app's UI, the pipeline service and the
 * headless share task run in one process, and each may have its own Expo module
 * instance, so none of this state can live on the module.
 *
 *  - unwrap the Device Key (`DeviceKeyStore`) and hand it to Rust (`configure`);
 *  - watch the network and forward every change to iroh (`networkChange`).
 *
 * Every function here blocks (Keystore, files, the library load): call them on
 * `Dispatchers.IO`, never on the JS thread or Expo's shared `AsyncFunctionQueue`.
 */
internal object IrohRuntime {
  @Volatile private var identity: IrohIdentity? = null
  private var dnsNameservers: List<String> = emptyList()
  private var watching = false
  private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

  /** Coalesces a burst of network callbacks (a switch fires several) into one call. */
  private val pendingChange = AtomicLong(0)
  private const val CHANGE_SETTLE_MS = 250L

  /**
   * The library loaded and holding the Device Key; returns the key's identity. Cheap
   * after the first call. `dns` (non-empty) replaces the DNS servers the next bind
   * uses; null keeps the current ones (empty at first: the system resolver).
   */
  @Synchronized
  fun ensureConfigured(context: Context, dns: List<String>? = null): IrohIdentity {
    val app = context.applicationContext
    IrohJni.ensureLoaded(app)
    val current = identity
    if (current != null && (dns == null || dns == dnsNameservers)) return current
    if (dns != null) dnsNameservers = dns
    val secret = DeviceKeyStore.loadOrCreate(app)
    val configured = try {
      irohConfigure(secret, dnsNameservers)
    } finally {
      secret.fill(0)
    }
    identity = configured
    startWatching(app)
    return configured
  }

  /**
   * Android does not tell native code that the network changed (iroh 1.3's
   * `Endpoint::network_change` docs), so changes are forwarded from here (gate A7).
   *
   * Two callbacks, because with a VPN up (Tailscale, which most paired phones run) the
   * default network *is* the VPN, and it doesn't change when Wi-Fi gives way to mobile
   * data (Stage A finding 1): the default-network callback alone never fired. The second
   * one watches the real networks underneath (`INTERNET` and `NOT_VPN`).
   */
  private fun startWatching(context: Context) {
    if (watching) return
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    watching = true
    try {
      cm.registerDefaultNetworkCallback(DefaultNetworkWatch())
    } catch (e: Exception) {
      Log.w(TAG, "default network callback not registered: ${e.message}")
    }
    try {
      val physical = NetworkRequest.Builder()
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        .build()
      cm.registerNetworkCallback(physical, PhysicalNetworkWatch())
    } catch (e: Exception) {
      Log.w(TAG, "non-VPN network callback not registered: ${e.message}")
    }
    // Both stay registered for the life of the process: the endpoint is per process
    // too, and `networkChange` is a no-op while it is stopped.
  }

  private fun notifyChange(reason: String) {
    val mine = pendingChange.incrementAndGet()
    scope.launch {
      delay(CHANGE_SETTLE_MS)
      if (pendingChange.get() != mine) return@launch
      Log.i(TAG, "network: $reason, telling iroh")
      try {
        irohNetworkChange()
      } catch (e: Exception) {
        Log.w(TAG, "network_change failed: ${e.message}")
      }
    }
  }

  /**
   * The default network. The first `onAvailable` after registering only reports the
   * network already in use and is skipped (the same rule as Stage A).
   */
  private class DefaultNetworkWatch : ConnectivityManager.NetworkCallback() {
    private var current: Network? = null
    private var addresses: String? = null

    override fun onAvailable(network: Network) {
      val previous = current
      current = network
      if (previous != null && previous != network) notifyChange("default network changed")
    }

    override fun onLost(network: Network) {
      if (network == current) {
        current = null
        addresses = null
        notifyChange("default network lost")
      }
    }

    override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
      if (network != current) return
      val now = linkProperties.linkAddresses.joinToString(",")
      val before = addresses
      addresses = now
      if (before != null && before != now) notifyChange("default network addresses changed")
    }
  }

  /**
   * Every non-VPN network with internet (Wi-Fi and mobile data can both be up). The
   * networks reported right after registering are the ones already there and are not
   * changes; after that, a network appearing, going away or changing its addresses is.
   */
  private class PhysicalNetworkWatch : ConnectivityManager.NetworkCallback() {
    private val registeredAt = SystemClock.elapsedRealtime()
    private val addresses = HashMap<Network, String>()

    private fun settling() = SystemClock.elapsedRealtime() - registeredAt < INITIAL_REPORT_MS

    override fun onAvailable(network: Network) {
      val added = synchronized(addresses) {
        if (addresses.containsKey(network)) false else {
          addresses[network] = ""
          true
        }
      }
      if (added && !settling()) notifyChange("non-VPN network available")
    }

    override fun onLost(network: Network) {
      val known = synchronized(addresses) { addresses.remove(network) != null }
      if (known) notifyChange("non-VPN network lost")
    }

    override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
      val now = linkProperties.linkAddresses.joinToString(",")
      val before = synchronized(addresses) { addresses.put(network, now) }
      if (!before.isNullOrEmpty() && before != now) notifyChange("non-VPN network addresses changed")
    }

    companion object {
      private const val INITIAL_REPORT_MS = 2_000L
    }
  }
}
