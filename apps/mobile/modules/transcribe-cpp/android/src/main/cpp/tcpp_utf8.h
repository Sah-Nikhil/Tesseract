// UTF-8 repair for transcript text leaving the native side.
//
// Some model families (Whisper's byte-level BPE above all) emit text as raw token bytes,
// so a multi-byte character (every Devanagari letter is three bytes) can be split across
// two segments, or a model can emit a lone continuation byte whose lead bytes it never
// produced. whisper.rn hit this (tmp/whisperrn-utf8/REPORT.md): Hermes stops converting a
// string at the first ill-formed byte, so one stray byte blanked a whole segment. This
// module's text reaches JS through Kotlin, whose decoder would turn the same byte into
// U+FFFD instead, which then lands in the user's memo and the molding prompt.
//
// The rule is the same as the repo's whisper.rn patch (patches/whisper.rn@0.7.4.patch):
// a character split across a segment boundary moves whole into the later segment, then
// every byte that is still not part of a well-formed sequence is dropped. Well-formed
// text passes through byte for byte.
//
// Header-only and free of JNI/transcribe.cpp so the host test (host/utf8_test.cpp) can
// compile exactly this file.
#pragma once

#include <cstddef>
#include <string>
#include <vector>

namespace tcpp {

// Length of the well-formed UTF-8 sequence at p (Unicode Table 3-7, the rules LLVM's
// isLegalUTF8 applies), or 0 if it is ill-formed or runs past end.
inline size_t utf8_sequence_length(const unsigned char * p, const unsigned char * end) {
    const unsigned char c = p[0];
    if (c < 0x80) {
        return 1;
    }
    size_t length = 0;
    unsigned char low = 0x80;
    unsigned char high = 0xBF;
    if (c >= 0xC2 && c <= 0xDF) {
        length = 2;
    } else if (c == 0xE0) {
        length = 3;
        low = 0xA0;
    } else if ((c >= 0xE1 && c <= 0xEC) || c == 0xEE || c == 0xEF) {
        length = 3;
    } else if (c == 0xED) {
        length = 3;
        high = 0x9F;
    } else if (c == 0xF0) {
        length = 4;
        low = 0x90;
    } else if (c >= 0xF1 && c <= 0xF3) {
        length = 4;
    } else if (c == 0xF4) {
        length = 4;
        high = 0x8F;
    } else {
        return 0;
    }
    if (static_cast<size_t>(end - p) < length || p[1] < low || p[1] > high) {
        return 0;
    }
    for (size_t i = 2; i < length; ++i) {
        if (p[i] < 0x80 || p[i] > 0xBF) {
            return 0;
        }
    }
    return length;
}

// Bytes at the end of text that begin a multi-byte character without finishing it.
inline size_t utf8_incomplete_tail(const std::string & text) {
    const size_t size = text.size();
    for (size_t back = 1; back <= 3 && back <= size; ++back) {
        const unsigned char c = static_cast<unsigned char>(text[size - back]);
        if (c >= 0x80 && c <= 0xBF) {
            continue;
        }
        size_t need = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC2 ? 2 : 1;
        if (c >= 0xF5 || (c >= 0x80 && c < 0xC2)) {
            need = 1;
        }
        return need > back ? back : 0;
    }
    return 0;
}

inline std::string utf8_drop_ill_formed(const std::string & text) {
    std::string out;
    out.reserve(text.size());
    const unsigned char * p = reinterpret_cast<const unsigned char *>(text.data());
    const unsigned char * end = p + text.size();
    while (p < end) {
        const size_t length = utf8_sequence_length(p, end);
        if (length == 0) {
            ++p;
            continue;
        }
        out.append(reinterpret_cast<const char *>(p), length);
        p += length;
    }
    return out;
}

// Repairs a run of segment texts in place: a character split across a boundary moves
// into the later segment, then ill-formed bytes are dropped from each.
inline void utf8_repair_segments(std::vector<std::string> & texts) {
    std::string carry;
    for (size_t i = 0; i < texts.size(); ++i) {
        std::string text = carry + texts[i];
        carry.clear();
        if (i + 1 < texts.size()) {
            const size_t tail = utf8_incomplete_tail(text);
            carry = text.substr(text.size() - tail);
            text.resize(text.size() - tail);
        }
        texts[i] = utf8_drop_ill_formed(text);
    }
}

}  // namespace tcpp
