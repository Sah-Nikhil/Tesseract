// v0.37 (ADR-0056, 2026-12-08 amendment): how many bytes of a WAV's `data` chunk to read.
//
// @siteed/audio-studio writes its WAV header with the `data` size 0 and rewrites it only when
// the recording stops; a recording the app was killed in keeps 0 (the phone's launch rescue
// fixes the header, `apps/mobile/src/lib/wav-repair.ts`). Some writers use 0xFFFFFFFF for
// "unknown length", and a truncated file declares more than it holds. In each of those cases
// the samples run to the end of the file, which is what the phone's JS reader
// (`wavDurationSeconds`) already assumes; before this, `read_wav` read 0 bytes and failed the
// memo as "WAV has no samples" (`ERR_TRANSCRIBE_CPP_AUDIO`, final at once).
//
// Header-only and pure, so `host/wav_test.cpp` checks it without the model.
#pragma once

#include <cstdint>

namespace tcpp {

// `declared`: the chunk's size field. `body`: the offset of its first byte. `file_size`: the
// file's length. Returns the bytes to read (never past the end of the file, never negative).
inline long long wav_data_bytes(uint32_t declared, long long body, long long file_size) {
    const long long available = file_size > body ? file_size - body : 0;
    if (declared == 0 || declared == 0xFFFFFFFFu || static_cast<long long>(declared) > available) {
        return available;
    }
    return static_cast<long long>(declared);
}

}  // namespace tcpp
