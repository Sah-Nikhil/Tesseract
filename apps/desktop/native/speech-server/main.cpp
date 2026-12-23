// speech-server: the phone's speech engine behind a local HTTP server, for the desktop.
//
//   speech-server -m <model.gguf> [--host 127.0.0.1] [--port 51759] [--threads N] [--no-hint]
//   speech-server --check [--host ...] [--port ...]
//
// GET  /           200 once the model is loaded (the port is bound only after that).
// POST /inference  multipart, as whisper-server takes it: `file` (16 kHz mono 16-bit WAV) and
//                  `language`. Replies with tcpp::run's JSON (tcpp_core.h), errors included
//                  as {"error", "code"} with status 500.
//
// One request runs at a time: a tcpp::Engine belongs to one thread at a time.
// --no-hint drops `language`: Nemotron decodes mixed Hindi and English better without it
// (docs/research/voice-transcription/PHONE_LAB_2026_12.md, the language-hint A/B).
// --check needs no model: it multiplies small matrices with the engine's own kernels, compares them
// with plain arithmetic, writes and reads a file in the temp folder, and then answers GET / only. scripts/build-speech-server.ts runs it on every
// build, so an exe that cannot start or uses the wrong instructions never reaches an installer.
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <random>
#include <string>
#include <vector>

#include "ggml-cpu.h"
#include "ggml.h"
#include "httplib.h"
#include "tcpp_core.h"

namespace fs = std::filesystem;

static const std::string TEMP_PREFIX = "tesseract-speech-";

// The app ends this process when it quits, also in the middle of a run, and then ~TempWav below never
// runs: the recording would stay in the temp folder. Each start removes those older than an hour; a
// younger one may belong to another copy of the app that is still running.
static void remove_leftovers() {
    std::error_code ec;
    for (fs::directory_iterator it(fs::temp_directory_path(ec), ec), end; !ec && it != end; it.increment(ec)) {
        const std::wstring name = it->path().filename().wstring();
        if (name.rfind(std::wstring(TEMP_PREFIX.begin(), TEMP_PREFIX.end()), 0) != 0 || it->path().extension() != L".wav") continue;
        std::error_code one;
        const auto written = fs::last_write_time(it->path(), one);
        if (!one && fs::file_time_type::clock::now() - written > std::chrono::hours(1)) fs::remove(it->path(), one);
    }
}

// The engine reads a file, so the upload is written to a private temp file and removed as soon
// as the run ends, whatever happened.
struct TempWav {
    fs::path path;
    explicit TempWav(const std::string & bytes) {
        std::random_device rd;
        char name[64];
        std::snprintf(name, sizeof name, "%s%08x%08x.wav", TEMP_PREFIX.c_str(), rd(), rd());
        path = fs::temp_directory_path() / name;
        std::ofstream out(path, std::ios::binary);
        out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    }
    ~TempWav() {
        std::error_code ec;
        fs::remove(path, ec);
    }
};

// What rows become once stored as `type`, and back. The left matrix is stored as when a model is made, the
// right one as the engine does while it runs: the two round halves differently.
static std::vector<float> stored(const std::vector<float> & v, ggml_type type, int width, bool left) {
    if (type == GGML_TYPE_F32) return v;
    const int rows = static_cast<int>(v.size()) / width;
    const size_t size = ggml_row_size(type, width);
    std::vector<char> data(size * rows);
    if (left) ggml_quantize_chunk(type, v.data(), data.data(), 0, rows, width, nullptr);
    else for (int r = 0; r < rows; ++r) ggml_get_type_traits_cpu(type)->from_float(v.data() + r * width, data.data() + r * size, width);
    std::vector<float> out(v.size());
    ggml_get_type_traits(type)->to_float(data.data(), out.data(), static_cast<int64_t>(v.size()));
    return out;
}

// Matrix products for every weight type a speech model uses, in shapes gemm.cpp takes and shapes it
// leaves to ggml, against a plain loop. Empty when all agree, else what differed.
static std::string check_kernels() {
    struct Shape { int width, rows, cols; };
    std::mt19937 rng(1);
    for (const Shape s : { Shape{ 1088, 64, 11 }, Shape{ 256, 352, 247 }, Shape{ 256, 24, 5 }, Shape{ 256, 16, 1 } }) {
        std::vector<float> a(s.width * s.rows), b(s.width * s.cols);
        for (float & v : a) v = static_cast<float>(rng() % 2001) / 1000.0f - 1.0f;
        for (float & v : b) v = static_cast<float>(rng() % 2001) / 1000.0f - 1.0f;
        for (const ggml_type type : { GGML_TYPE_F32, GGML_TYPE_F16, GGML_TYPE_Q8_0 }) {
            const std::vector<float> want_a = stored(a, type, s.width, true), want_b = stored(b, type, s.width, false);
            ggml_context * ctx = ggml_init({ 16 * 1024 * 1024, nullptr, false });
            if (!ctx) return "ggml_init failed";
            ggml_tensor * ta = ggml_new_tensor_2d(ctx, type, s.width, s.rows);
            ggml_tensor * tb = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, s.width, s.cols);
            ggml_quantize_chunk(type, a.data(), ta->data, 0, s.rows, s.width, nullptr);
            std::memcpy(tb->data, b.data(), b.size() * sizeof(float));
            ggml_tensor * product = ggml_mul_mat(ctx, ta, tb);
            ggml_cgraph * graph = ggml_new_graph(ctx);
            ggml_build_forward_expand(graph, product);
            bool ok = ggml_graph_compute_with_ctx(ctx, graph, 3) == GGML_STATUS_SUCCESS;
            const float * got = static_cast<const float *>(product->data);
            // ggml may take b as it is or as half floats; both are right.
            const std::vector<float> & other = type == GGML_TYPE_F16 ? b : want_b;
            for (int c = 0; ok && c < s.cols; ++c) {
                for (int r = 0; ok && r < s.rows; ++r) {
                    double want = 0;
                    for (int i = 0; i < s.width; ++i) want += static_cast<double>(want_a[r * s.width + i]) * other[c * s.width + i];
                    ok = std::fabs(got[c * s.rows + r] - want) < 0.001;
                }
            }
            ggml_free(ctx);
            if (!ok) return "wrong matrix product for " + std::string(ggml_type_name(type)) + ", " + std::to_string(s.rows) + " rows by " + std::to_string(s.cols);
        }
    }
    return "";
}

// Whether an upload can be written and then opened by the narrow path the engine is given.
static bool temp_folder_works() {
    try {
        const TempWav wav("x");
        return std::ifstream(wav.path.string(), std::ios::binary).get() == 'x';
    } catch (const std::exception &) {  // a folder name the code page does not have
        return false;
    }
}

int main(int argc, char ** argv) {
    std::string model, host = "127.0.0.1";
    int port = 51759, threads = 0;
    bool hint = true, check = false;
    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        const bool more = i + 1 < argc;
        if (a == "-m" && more) model = argv[++i];
        else if (a == "--host" && more) host = argv[++i];
        else if (a == "--port" && more) port = std::atoi(argv[++i]);
        else if (a == "--threads" && more) threads = std::atoi(argv[++i]);
        else if (a == "--no-hint") hint = false;
        else if (a == "--check") check = true;
        else {
            std::fprintf(stderr, "unknown or incomplete argument: %s\n", a.c_str());
            return 2;
        }
    }
    remove_leftovers();
    if (check) {
        const std::string wrong = check_kernels();
        if (!wrong.empty()) {
            std::fprintf(stderr, "check failed: %s\n", wrong.c_str());
            return 1;
        }
        if (!temp_folder_works()) {
            std::fprintf(stderr, "check failed: no file can be written to and read from the temp folder\n");
            return 1;
        }
        std::fprintf(stderr, "%s\n", tcpp::version().c_str());
        httplib::Server server;
        server.Get("/", [](const httplib::Request &, httplib::Response & res) {
            res.set_content("{\"check\":\"ok\"}", "application/json");
        });
        return server.listen(host, port) ? 0 : 1;
    }
    if (model.empty()) {
        std::fprintf(stderr, "usage: speech-server -m <model.gguf> [--host H] [--port P] [--threads N] [--no-hint]\n");
        return 2;
    }

    tcpp::Engine * engine = nullptr;
    const std::string info = tcpp::load(model, threads, &engine);
    std::fprintf(stderr, "%s\n%s\n", tcpp::version().c_str(), info.c_str());
    if (!engine) return 1;

    std::mutex one_run;
    uint64_t run_id = 0;
    httplib::Server server;
    server.Get("/", [&](const httplib::Request &, httplib::Response & res) { res.set_content(info, "application/json"); });
    server.Post("/inference", [&](const httplib::Request & req, httplib::Response & res) {
        if (!req.has_file("file")) {
            res.status = 400;
            res.set_content("{\"error\":\"no file\",\"code\":\"bad_args\"}", "application/json");
            return;
        }
        std::string language;
        if (hint && req.has_file("language")) language = req.get_file_value("language").content;
        if (language == "auto") language.clear();
        std::string out;
        {
            const std::lock_guard<std::mutex> lock(one_run);
            const TempWav wav(req.get_file_value("file").content);
            out = tcpp::run(engine, wav.path.string(), language, threads, ++run_id);
        }
        if (out.rfind("{\"error\"", 0) == 0) res.status = 500;
        res.set_content(out, "application/json");
    });

    std::fprintf(stderr, "listening on %s:%d\n", host.c_str(), port);
    if (!server.listen(host, port)) {
        std::fprintf(stderr, "could not listen on %s:%d\n", host.c_str(), port);
        tcpp::free_engine(engine);
        return 1;
    }
    tcpp::free_engine(engine);
    return 0;
}
