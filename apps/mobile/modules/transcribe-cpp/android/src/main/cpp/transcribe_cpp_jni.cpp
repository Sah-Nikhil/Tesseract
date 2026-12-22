// JNI bridge for TranscribeCppNative (Kotlin). Results come back as UTF-8 bytes, not a
// jstring: NewStringUTF expects *modified* UTF-8 and mangles (or, under CheckJNI, aborts
// on) the 4-byte characters a transcript can contain. Kotlin decodes them as UTF-8.
//
// Every variant .so (CMakeLists.txt) is built from this same file, so they all export the
// same symbols. Only one variant is ever loaded in a process (TranscribeCppNative picks it).

#include <jni.h>

#include <string>

#include "tcpp_core.h"

namespace {

// Inputs arrive as UTF-8 byte arrays (Kotlin's String.toByteArray(UTF_8)), not jstring:
// GetStringUTFChars yields *modified* UTF-8 (U+0000 as C0 80, non-BMP characters as two
// 3-byte surrogates), which would open the wrong file for a path holding an emoji.
std::string to_std(JNIEnv * env, jbyteArray b) {
    if (b == nullptr) return {};
    const jsize n = env->GetArrayLength(b);
    std::string out(static_cast<size_t>(n), ' ');
    if (n > 0) env->GetByteArrayRegion(b, 0, n, reinterpret_cast<jbyte *>(&out[0]));
    return out;
}

jbyteArray to_bytes(JNIEnv * env, const std::string & s) {
    jbyteArray arr = env->NewByteArray(static_cast<jsize>(s.size()));
    if (arr != nullptr) {
        env->SetByteArrayRegion(arr, 0, static_cast<jsize>(s.size()), reinterpret_cast<const jbyte *>(s.data()));
    }
    return arr;
}

std::string exception_json(const char * what) {
    std::string msg = std::string("native exception: ") + what;
    std::string out = "{\"error\":\"";
    for (char c : msg) {
        if (c == '"' || c == '\\') out += '\\';
        if (static_cast<unsigned char>(c) >= 0x20) out += c;
    }
    return out + "\",\"code\":\"run_failed\"}";
}

}  // namespace

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_transcribecpp_TranscribeCppNative_nativeVersion(JNIEnv * env, jobject /*thiz*/) {
    return to_bytes(env, tcpp::version());
}

// out[0] receives the Engine pointer (0 on failure); the return value is the JSON result.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_transcribecpp_TranscribeCppNative_nativeLoad(JNIEnv * env, jobject /*thiz*/, jbyteArray model,
                                                               jint threads, jlongArray out) {
    std::string json;
    tcpp::Engine * engine = nullptr;
    try {
        json = tcpp::load(to_std(env, model), threads, &engine);
    } catch (const std::exception & e) {
        json = exception_json(e.what());
        engine = nullptr;
    } catch (...) {
        json = exception_json("unknown");
        engine = nullptr;
    }
    const jlong handle = reinterpret_cast<jlong>(engine);
    env->SetLongArrayRegion(out, 0, 1, &handle);
    return to_bytes(env, json);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_transcribecpp_TranscribeCppNative_nativeRun(JNIEnv * env, jobject /*thiz*/, jlong handle,
                                                              jbyteArray wav, jbyteArray language, jint threads,
                                                              jlong run_id) {
    std::string json;
    try {
        json = tcpp::run(reinterpret_cast<tcpp::Engine *>(handle), to_std(env, wav), to_std(env, language), threads,
                         static_cast<uint64_t>(run_id));
    } catch (const std::exception & e) {
        json = exception_json(e.what());
    } catch (...) {
        json = exception_json("unknown");
    }
    return to_bytes(env, json);
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_transcribecpp_TranscribeCppNative_nativeAbort(JNIEnv * /*env*/, jobject /*thiz*/, jlong run_id) {
    tcpp::abort_run(static_cast<uint64_t>(run_id));
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_transcribecpp_TranscribeCppNative_nativeFree(JNIEnv * /*env*/, jobject /*thiz*/, jlong handle) {
    tcpp::free_engine(reinterpret_cast<tcpp::Engine *>(handle));
}
