package expo.modules.irohtransport

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * v0.32 Stage A: the module as every normal build compiles it — no native library, no
 * JNA. `isAvailable()` is false, so the JS side keeps the TCP transport. The real module
 * is in `src/iroh`, compiled only with `EXPO_PUBLIC_IROH_PROTO=1` (see `build.gradle`).
 */
class IrohTransportModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("IrohTransport")

    Function("isAvailable") { false }
  }
}
