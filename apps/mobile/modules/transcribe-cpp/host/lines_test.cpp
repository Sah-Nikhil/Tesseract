// Host test for tcpp_lines.h: lines built from word timestamps (Parakeet family).
#include <cstdio>
#include <string>
#include <vector>

#include "tcpp_lines.h"

static int failures = 0;

static void check(bool ok, const char * what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) ++failures;
}

int main() {
    using tcpp::lines_from_words;
    using tcpp::TimedText;

    // Unspaced words (joined with one space), a 900 ms pause starts a new line.
    std::vector<TimedText> w = { { "hello", 0, 400 }, { "world.", 450, 900 }, { "next", 1800, 2100 } };
    auto l = lines_from_words(w);
    check(l.size() == 2 && l[0].text == "hello world." && l[0].t0_ms == 0 && l[0].t1_ms == 900 &&
              l[1].text == "next" && l[1].t0_ms == 1800,
          "a pause of 700 ms or more starts a new line");

    // Sentence end after a line of 1.5 s or more starts a new line; Devanagari danda counts.
    w = { { " यह", 0, 600 }, { " ठीक", 650, 1200 }, { " है।", 1250, 1700 }, { " अब", 1750, 2000 } };
    l = lines_from_words(w);
    check(l.size() == 2 && l[0].text == "यह ठीक है।" && l[1].text == "अब", "danda ends a line once it is long enough");

    // A sentence end in a very short line does not split it.
    w = { { "Hi.", 0, 300 }, { "there", 350, 700 } };
    l = lines_from_words(w);
    check(l.size() == 1 && l[0].text == "Hi. there", "a short line is not split at its first full stop");

    // No line runs past 12 s.
    w.clear();
    for (int i = 0; i < 40; ++i) w.push_back({ "w", i * 500, i * 500 + 450 });
    l = lines_from_words(w);
    bool capped = !l.empty();
    for (const auto & x : l) capped = capped && (x.t1_ms - x.t0_ms) <= tcpp::kMaxLineMs;
    check(capped && l.size() >= 2, "lines are capped at 12 s");

    // Times that go backwards or a zero-length token never produce an out-of-order line.
    w = { { "a", 1000, 1400 }, { ".", 0, 0 }, { "b", 1300, 1600 }, { "c", 3000, 3200 } };
    l = lines_from_words(w);
    bool ordered = !l.empty();
    for (size_t i = 0; i < l.size(); ++i) {
        ordered = ordered && l[i].t0_ms <= l[i].t1_ms && (i == 0 || l[i - 1].t1_ms <= l[i].t0_ms);
    }
    check(ordered && l.size() == 2 && l[0].text == "a . b" && l[0].t1_ms == 1600 && l[1].text == "c",
          "backwards or zero-length word times keep lines in time order");

    // Blank words are skipped; empty input gives no lines.
    check(lines_from_words({ { " ", 0, 10 } }).empty() && lines_from_words({}).empty(), "blank or no words give no lines");

    std::printf("%d failure(s)\n", failures);
    return failures == 0 ? 0 : 1;
}
