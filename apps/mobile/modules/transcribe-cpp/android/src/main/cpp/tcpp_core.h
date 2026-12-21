// transcribe-cpp: the platform-neutral half of the TranscribeCpp module.
//
// The JNI bridge (transcribe_cpp_jni.cpp) and the host check driver (host/host_main.cpp)
// both call only these functions, so a host run exercises the code the APK ships.
//
// Threading contract (the Kotlin module enforces it): one Engine is used by one thread
// at a time; load / run / free never overlap on the same Engine. abort_run() is the only
// function that may be called from another thread while run() is in flight.
#pragma once

#include <cstdint>
#include <string>

namespace tcpp {

struct Engine;

// One line describing the build: transcribe.cpp version and pinned commit, this .so's
// CPU variant and compile flags, and the CPU features ggml detects at runtime.
std::string version();

// Loads a GGUF model on the CPU backend and opens a session. threads <= 0 lets
// transcribe.cpp pick (affinity-aware). On success *out is set and the result is a JSON
// object describing the model ({"arch","modelVariant","backend","loadMs",
// "maxTimestampKind","threads"}); on failure *out stays null and the result is
// {"error":..., "code":"load_failed"|"bad_args"}.
std::string load(const std::string & model_path, int threads, Engine ** out);

// Transcribes a 16 kHz mono 16-bit PCM WAV with the loaded model. run_id identifies this
// run for abort_run(); it must be non-zero and should never repeat within a process.
// threads > 0 and different from the session's count re-opens the session first.
// language empty = no hint; a model that rejects the hint is re-run once without it.
//
// Returns JSON. On success:
//   {"transcript", "segments":[{"text","t0Ms","t1Ms"}...], "timestampKind",
//    "lineSource": "words" | "segments" | "none",
//    "timings":{"computeMs","audioMs","melMs","encodeMs","decodeMs"},
//    "languageIgnored", "inputTooShort", "partial": null | "<status>", "arch", "threads"}
// Lines come from word timestamps where the family has them (tcpp_lines.h), else from the
// family's segments, else there are none.
// A truncated or repetition-stopped decode still succeeds, with "partial" set.
// On failure: {"error":..., "code":"aborted"|"bad_audio"|"run_failed"|"bad_args"}; an
// aborted run also carries "partialTranscript" (text from chunks finished before the abort).
// All text in the result is valid UTF-8 (tcpp_utf8.h).
std::string run(Engine * engine, const std::string & wav_path, const std::string & language, int threads,
                uint64_t run_id);

// Asks the run with this id to stop at its next abort checkpoint (between chunks and
// after each decode step; transcribe.cpp cannot stop inside one encoder pass). Safe from
// any thread at any time, including before that run has started or after it ended.
void abort_run(uint64_t run_id);

// Frees the session and model. Null is a no-op. Never call while run() is in flight.
void free_engine(Engine * engine);

}  // namespace tcpp
