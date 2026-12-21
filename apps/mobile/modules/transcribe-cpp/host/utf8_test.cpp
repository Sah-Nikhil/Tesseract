// Host test for tcpp_utf8.h, the repair every transcript passes through before it leaves
// native code. Cases follow tmp/whisperrn-utf8 (the whisper.rn Hindi bug).
#include <cstdio>
#include <string>
#include <vector>

#include "tcpp_utf8.h"

static int failures = 0;

static void check(bool ok, const char * what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) ++failures;
}

int main() {
    using tcpp::utf8_drop_ill_formed;
    using tcpp::utf8_repair_segments;

    const std::string namaste = "\xE0\xA4\xA8\xE0\xA4\xAE\xE0\xA4\xB8\xE0\xA5\x8D\xE0\xA4\xA4\xE0\xA5\x87";  // नमस्ते
    check(utf8_drop_ill_formed("However, due to") == "However, due to", "ASCII passes byte for byte");
    check(utf8_drop_ill_formed(namaste) == namaste, "well-formed Devanagari passes byte for byte");
    check(utf8_drop_ill_formed("\xF0\x9F\x98\x80 ok") == "\xF0\x9F\x98\x80 ok", "4-byte character passes");
    // The whisper fine-tune's first token: a lone continuation byte B5.
    check(utf8_drop_ill_formed("\xB5" + namaste) == namaste, "orphan continuation byte at the start is dropped");
    check(utf8_drop_ill_formed("ab\xA4" "cd") == "abcd", "orphan byte mid-string is dropped, the rest kept");
    check(utf8_drop_ill_formed("ab\xE0\xA4") == "ab", "unfinished final character is dropped");
    check(utf8_drop_ill_formed("\xC0\xAF") == "", "overlong encoding is dropped");
    check(utf8_drop_ill_formed("\xED\xA0\x80") == "", "UTF-16 surrogate encoding is dropped");

    // A character split across a segment boundary moves whole into the later segment.
    std::vector<std::string> segs = {"ab\xE0\xA4", "\xA8 cd"};
    utf8_repair_segments(segs);
    check(segs[0] == "ab" && segs[1] == "\xE0\xA4\xA8 cd", "split character moves into the later segment");

    // Split over three segments (lead bytes two segments back).
    segs = {"x\xE0", "\xA4", "\xA8y"};
    utf8_repair_segments(segs);
    check(segs[0] == "x" && segs[1] == "" && segs[2] == "\xE0\xA4\xA8y", "character split over three segments is rebuilt");

    // The last segment's unfinished tail has nowhere to go and is dropped.
    segs = {"ok", "end\xE0\xA4"};
    utf8_repair_segments(segs);
    check(segs[1] == "end", "trailing partial character on the last segment is dropped");

    segs = {" However,", " styles"};
    utf8_repair_segments(segs);
    check(segs[0] == " However," && segs[1] == " styles", "clean segments are untouched");

    std::printf("%d failure(s)\n", failures);
    return failures == 0 ? 0 : 1;
}
