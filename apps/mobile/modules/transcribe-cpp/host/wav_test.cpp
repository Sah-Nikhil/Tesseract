// Host test for tcpp_wav.h: a WAV whose data size is 0 (a recording the app was killed in),
// unknown (0xFFFFFFFF) or past the end of the file is read to the end of the file.
// Given the path of scripts/lib/fixtures/crashed-recording.wav, also checks the real file:
// 44-byte audio-studio header with both sizes 0, 48 000 bytes of samples, one stray byte.
#include <cstdio>
#include <fstream>
#include <vector>

#include "tcpp_wav.h"

static int failures = 0;

static void check(bool ok, const char * what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) ++failures;
}

int main(int argc, char ** argv) {
    using tcpp::wav_data_bytes;
    check(wav_data_bytes(1000, 44, 2044) == 1000, "a declared size inside the file is read as declared");
    check(wav_data_bytes(0, 44, 2044) == 2000, "size 0 reads to the end of the file");
    check(wav_data_bytes(0xFFFFFFFFu, 44, 2044) == 2000, "size 0xFFFFFFFF reads to the end of the file");
    check(wav_data_bytes(5000, 44, 2044) == 2000, "a size past the end is cut to the end");
    check(wav_data_bytes(0, 44, 40) == 0, "a body past the end reads nothing, never negative");

    if (argc > 1) {
        std::ifstream f(argv[1], std::ios::binary);
        std::vector<unsigned char> b((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
        check(b.size() == 48045, "the fixture is the expected length");
        if (b.size() >= 44) {
            const uint32_t declared = b[40] | (b[41] << 8) | (b[42] << 16) | (static_cast<uint32_t>(b[43]) << 24);
            check(declared == 0, "the fixture's data size is 0, as audio-studio leaves it");
            const long long bytes = wav_data_bytes(declared, 44, static_cast<long long>(b.size()));
            check(bytes / 2 == 24000, "the fixture yields 24 000 samples (1.5 s at 16 kHz)");
        }
    }
    std::printf("%s\n", failures == 0 ? "all passed" : "FAILURES");
    return failures == 0 ? 0 : 1;
}
