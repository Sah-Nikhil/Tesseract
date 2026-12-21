// Lines from word timestamps, for families whose segments are whole utterances.
//
// The Parakeet family (Parakeet TDT/RNNT/CTC, Nemotron, SraVaani) returns ONE segment for
// all audio below its long-form threshold: a 41 s Hindi clip came back as a single line
// 1120-41200 ms on the host check, which makes tap-to-play (ADR-0054) useless. Those
// families do report per-word times (TDT/RNNT token frames, at no extra decode cost), so
// the module asks for word timestamps and groups words into lines here.
//
// Rules, in order, for whether a word starts a new line:
//   1. the silence before it is at least kPauseMs;
//   2. the previous word ends a sentence (. ? ! । ॥ or the full-width forms) and the
//      line is already at least kMinSentenceLineMs long;
//   3. adding it would make the line longer than kMaxLineMs.
// Word text is joined as the model wrote it when words carry their own leading space,
// otherwise with one space. Word times are made non-decreasing first (a word starting
// before the previous one ended, or a zero-length token, is moved to that end), so lines
// always come out in time order (review N3). Header-only so the host test compiles exactly this file.
#pragma once

#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

namespace tcpp {

struct TimedText {
    std::string text;
    int64_t     t0_ms = 0;
    int64_t     t1_ms = 0;
};

constexpr int64_t kPauseMs           = 700;
constexpr int64_t kMinSentenceLineMs = 1500;
constexpr int64_t kMaxLineMs         = 12000;

inline bool ends_sentence(const std::string & w) {
    std::string s = w;
    while (!s.empty() && (s.back() == ' ' || s.back() == '"' || s.back() == '\'' || s.back() == ')')) s.pop_back();
    if (s.empty()) return false;
    const char c = s.back();
    if (c == '.' || c == '?' || c == '!') return true;
    auto ends_with = [&](const char * suffix) {
        const std::string x(suffix);
        return s.size() >= x.size() && s.compare(s.size() - x.size(), x.size(), x) == 0;
    };
    // । (U+0964), ॥ (U+0965), 。(U+3002), ？(U+FF1F), ！(U+FF01)
    return ends_with("\xE0\xA5\xA4") || ends_with("\xE0\xA5\xA5") || ends_with("\xE3\x80\x82") ||
           ends_with("\xEF\xBC\x9F") || ends_with("\xEF\xBC\x81");
}

inline std::string trim_spaces(const std::string & s) {
    size_t a = 0;
    size_t b = s.size();
    while (a < b && s[a] == ' ') ++a;
    while (b > a && s[b - 1] == ' ') --b;
    return s.substr(a, b - a);
}

inline std::vector<TimedText> lines_from_words(const std::vector<TimedText> & words) {
    std::vector<TimedText> lines;
    bool spaced = false;
    for (const auto & w : words) {
        if (!w.text.empty() && w.text[0] == ' ') {
            spaced = true;
            break;
        }
    }
    TimedText cur;
    bool have = false;
    std::string prev_text;
    int64_t last_end = 0;
    for (const auto & raw : words) {
        if (trim_spaces(raw.text).empty()) continue;
        TimedText w = raw;
        w.t0_ms = std::max(w.t0_ms, last_end);
        w.t1_ms = std::max(w.t1_ms, w.t0_ms);
        last_end = w.t1_ms;
        if (have) {
            const bool pause = w.t0_ms - cur.t1_ms >= kPauseMs;
            const bool sentence = ends_sentence(prev_text) && cur.t1_ms - cur.t0_ms >= kMinSentenceLineMs;
            const bool too_long = w.t1_ms - cur.t0_ms > kMaxLineMs;
            if (pause || sentence || too_long) {
                cur.text = trim_spaces(cur.text);
                lines.push_back(cur);
                have = false;
            }
        }
        if (!have) {
            cur = TimedText{ trim_spaces(w.text), w.t0_ms, w.t1_ms };
            have = true;
        } else {
            cur.text += spaced ? w.text : " " + trim_spaces(w.text);
            cur.t1_ms = std::max(cur.t1_ms, w.t1_ms);
        }
        prev_text = w.text;
    }
    if (have) {
        cur.text = trim_spaces(cur.text);
        lines.push_back(cur);
    }
    return lines;
}

}  // namespace tcpp
