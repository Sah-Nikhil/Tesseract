// Host check driver for the TranscribeCpp module: runs the module's own tcpp_core.cpp.
//
//   tcpp_host <model.gguf> <audio.wav> [threads] [language] [--abort-after-ms N] [--runs K]
//
// Prints version, the load JSON and each run's JSON with its wall time. --abort-after-ms
// calls tcpp::abort_run from a second thread N ms into the run, the way the Kotlin module's
// abort() does, and reports how long the run took to return after the abort. --runs K runs
// the same audio K times on one loaded model (the second run then shows a warm session),
// and aborts only the first.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>

#include "tcpp_core.h"

using clk = std::chrono::steady_clock;

static double ms(clk::time_point a, clk::time_point b) {
    return std::chrono::duration<double, std::milli>(b - a).count();
}

int main(int argc, char ** argv) {
    if (argc < 3) {
        std::fprintf(stderr, "usage: %s <model.gguf> <audio.wav> [threads] [language] [--abort-after-ms N] [--runs K]\n",
                     argv[0]);
        return 2;
    }
    int threads = 0;
    std::string language;
    long abort_after = -1;
    int runs = 1;
    int pos = 0;
    for (int i = 3; i < argc; ++i) {
        if (std::strcmp(argv[i], "--abort-after-ms") == 0 && i + 1 < argc) {
            abort_after = std::atol(argv[++i]);
        } else if (std::strcmp(argv[i], "--runs") == 0 && i + 1 < argc) {
            runs = std::atoi(argv[++i]);
        } else if (pos == 0) {
            threads = std::atoi(argv[i]);
            ++pos;
        } else {
            language = argv[i];
        }
    }

    std::printf("version: %s\n", tcpp::version().c_str());
    tcpp::Engine * engine = nullptr;
    std::string info = tcpp::load(argv[1], threads, &engine);
    std::printf("load: %s\n", info.c_str());
    if (!engine) return 1;

    int rc = 0;
    for (int r = 1; r <= runs; ++r) {
        const uint64_t run_id = static_cast<uint64_t>(r);
        std::atomic<bool> done{false};
        clk::time_point abort_at{};
        std::thread aborter;
        if (abort_after >= 0 && r == 1) {
            aborter = std::thread([&] {
                const auto until = clk::now() + std::chrono::milliseconds(abort_after);
                while (!done.load() && clk::now() < until) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                if (!done.load()) {
                    abort_at = clk::now();
                    tcpp::abort_run(run_id);
                }
            });
        }
        const auto t0 = clk::now();
        std::string out = tcpp::run(engine, argv[2], language, threads, run_id);
        const auto t1 = clk::now();
        done = true;
        if (aborter.joinable()) aborter.join();
        std::printf("run %d (%.0f ms): %s\n", r, ms(t0, t1), out.c_str());
        if (abort_at != clk::time_point{}) {
            std::printf("abort: requested at %.0f ms, run returned %.0f ms after the request\n", ms(t0, abort_at),
                        ms(abort_at, t1));
        }
        if (out.rfind("{\"error\"", 0) == 0 && out.find("\"aborted\"") == std::string::npos) rc = 1;
    }
    tcpp::free_engine(engine);
    std::printf("freed\n");
    return rc;
}
