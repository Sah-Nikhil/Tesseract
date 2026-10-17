//! The one hand-written JNI entry point.
//!
//! iroh's default DNS resolver reads Android's DNS servers over JNI
//! (`LinkProperties.getDnsServers()`), which needs a `JavaVM` and an application
//! `Context` published to `ndk_context` before the endpoint is built (iroh 1.3,
//! `Endpoint` docs, "Usage on Android"). Nothing else in this library uses JNI;
//! everything else goes through UniFFI.
//!
//! Kotlin: `IrohJni.installContext(context.applicationContext)`, after
//! `System.loadLibrary("tesseract_iroh")`. Compiled on every target so a host
//! `cargo check` covers it; the iroh call itself exists only on Android.

use std::sync::Once;

static INSTALLED: Once = Once::new();

/// Publish the VM and a global reference to `context` to iroh's resolver, once per
/// process. Returns `true` when the context is (or already was) installed.
///
/// # Safety
///
/// Called by the JVM with a valid `JNIEnv` and a live `Context` reference. The global
/// reference it creates is deliberately never deleted: `ndk_context` requires the
/// pointer to stay valid until the process exits.
#[no_mangle]
pub unsafe extern "system" fn Java_expo_modules_irohtransport_IrohJni_installContext(
    env: *mut jni_sys::JNIEnv,
    _this: jni_sys::jobject,
    context: jni_sys::jobject,
) -> jni_sys::jboolean {
    if INSTALLED.is_completed() {
        return jni_sys::JNI_TRUE;
    }
    if env.is_null() || (*env).is_null() || context.is_null() {
        return jni_sys::JNI_FALSE;
    }
    let fns = &**env;
    let (Some(get_java_vm), Some(new_global_ref)) = (fns.GetJavaVM, fns.NewGlobalRef) else {
        return jni_sys::JNI_FALSE;
    };
    let mut vm: *mut jni_sys::JavaVM = std::ptr::null_mut();
    if get_java_vm(env, &mut vm) != jni_sys::JNI_OK || vm.is_null() {
        return jni_sys::JNI_FALSE;
    }
    let global = new_global_ref(env, context);
    if global.is_null() {
        return jni_sys::JNI_FALSE;
    }
    INSTALLED.call_once(|| {
        #[cfg(target_os = "android")]
        iroh::dns::install_android_jni_context(vm.cast(), global.cast());
        // Off Android there is no resolver to give it to (iroh only defines the
        // function there); keeping the rest compiled lets a host `cargo check` cover it.
        #[cfg(not(target_os = "android"))]
        let _ = (vm, global);
    });
    jni_sys::JNI_TRUE
}
