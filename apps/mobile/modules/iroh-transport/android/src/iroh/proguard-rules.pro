# v0.32: JNA finds native functions and callback interfaces by reflection, and
# the UniFFI bindings are called through it. Release builds have R8 off today
# (android.enableMinifyInReleaseBuilds); these rules keep the transport working if
# that changes.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.tesseract_iroh.** { *; }
-keepclasseswithmembernames class expo.modules.irohtransport.IrohJni {
  native <methods>;
}
