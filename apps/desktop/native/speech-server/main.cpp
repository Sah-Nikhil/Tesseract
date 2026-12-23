// speech-server: the phone's speech engine behind a local HTTP server, for the desktop.
//
//   speech-server -m <model.gguf> [--host 127.0.0.1] [--port 51759] [--threads N] [--no-hint]
//
// GET  /           200 once the model is loaded (the port is bound only after that).
// POST /inference  multipart, as whisper-server takes it: `file` (16 kHz mono 16-bit WAV) and
//                  `language`. Replies with tcpp::run's JSON (tcpp_core.h), errors included
//                  as {"error", "code"} with status 500.
//
// One request runs at a time: a tcpp::Engine belongs to one thread at a time.
// --no-hint drops `language`: Nemotron decodes mixed Hindi and English better without it
// (docs/research/voice-transcription/PHONE_LAB_2026_12.md, the language-hint A/B).
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <random>
#include <string>

#include "httplib.h"
#include "tcpp_core.h"

namespace fs = std::filesystem;

// The engine reads a file, so the upload is written to a private temp file and removed as soon
// as the run ends, whatever happened.
struct TempWav {
    fs::path path;
    explicit TempWav(const std::string & bytes) {
        std::random_device rd;
        char name[64];
        std::snprintf(name, sizeof name, "tesseract-speech-%08x%08x.wav", rd(), rd());
        path = fs::temp_directory_path() / name;
        std::ofstream out(path, std::ios::binary);
        out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    }
    ~TempWav() {
        std::error_code ec;
        fs::remove(path, ec);
    }
};

int main(int argc, char ** argv) {
    std::string model, host = "127.0.0.1";
    int port = 51759, threads = 0;
    bool hint = true;
    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        const bool more = i + 1 < argc;
        if (a == "-m" && more) model = argv[++i];
        else if (a == "--host" && more) host = argv[++i];
        else if (a == "--port" && more) port = std::atoi(argv[++i]);
        else if (a == "--threads" && more) threads = std::atoi(argv[++i]);
        else if (a == "--no-hint") hint = false;
        else {
            std::fprintf(stderr, "unknown or incomplete argument: %s\n", a.c_str());
            return 2;
        }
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
