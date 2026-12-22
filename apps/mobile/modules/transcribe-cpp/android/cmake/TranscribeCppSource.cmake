# The pinned transcribe.cpp source: one place for the pin, shared by the Android build
# (../CMakeLists.txt) and the host check build (../../host/CMakeLists.txt).
#
# The source is not committed. The full tree is ~105 MB (34 MB of it vendored ggml,
# 47 MB sample audio); instead the build downloads GitHub's archive of the exact commit
# and refuses to use it unless its SHA-256 matches. Changing the pin means changing all
# three values below together (scripts/lib/transcribe-cpp-module.test.ts checks their
# shape and that the URL names the commit).
#
# Sets TRANSCRIBE_CPP_SRC to the source root.
#
# Overrides:
#   TRANSCRIBE_CPP_SOURCE_DIR (CMake cache or environment): use this checkout instead.
#     Not verified against the pin; for offline work only, and the build says so.
#   TRANSCRIBE_CPP_DOWNLOAD_DIR (CMake cache or environment): where the verified archive
#     is kept between builds. Default: <module>/android/.transcribe-cpp (gitignored), so a
#     clean build or a second variant never downloads it again. Offline builds that keep both
#     the hash check and the abort hook: put the verified archive
#     (transcribe.cpp-<commit>.tar.gz) in this folder beforehand (review N6).

set(TRANSCRIBE_CPP_VERSION "0.5.2")
set(TRANSCRIBE_CPP_COMMIT "af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982")
set(TRANSCRIBE_CPP_SHA256 "c68eb505aaaddb16fc14ed25e52e029664322a5fa56167422f3aea3f8e057c8c")
set(TRANSCRIBE_CPP_URL "https://github.com/handy-computer/transcribe.cpp/archive/${TRANSCRIBE_CPP_COMMIT}.tar.gz")

set(_tcpp_module_android_dir "${CMAKE_CURRENT_LIST_DIR}/..")

if(NOT TRANSCRIBE_CPP_SOURCE_DIR AND DEFINED ENV{TRANSCRIBE_CPP_SOURCE_DIR})
    set(TRANSCRIBE_CPP_SOURCE_DIR "$ENV{TRANSCRIBE_CPP_SOURCE_DIR}")
endif()
if(NOT TRANSCRIBE_CPP_DOWNLOAD_DIR)
    if(DEFINED ENV{TRANSCRIBE_CPP_DOWNLOAD_DIR})
        set(TRANSCRIBE_CPP_DOWNLOAD_DIR "$ENV{TRANSCRIBE_CPP_DOWNLOAD_DIR}")
    else()
        get_filename_component(TRANSCRIBE_CPP_DOWNLOAD_DIR "${_tcpp_module_android_dir}/.transcribe-cpp" ABSOLUTE)
    endif()
endif()

if(TRANSCRIBE_CPP_SOURCE_DIR)
    if(NOT EXISTS "${TRANSCRIBE_CPP_SOURCE_DIR}/CMakeLists.txt")
        message(FATAL_ERROR "TRANSCRIBE_CPP_SOURCE_DIR=${TRANSCRIBE_CPP_SOURCE_DIR} has no CMakeLists.txt")
    endif()
    message(WARNING "transcribe.cpp: using ${TRANSCRIBE_CPP_SOURCE_DIR} UNVERIFIED (not the pinned archive "
                    "${TRANSCRIBE_CPP_COMMIT}) and WITHOUT the ggml abort hook (below), so an abort "
                    "waits for the current encoder pass; never ship a build made this way")
    set(TRANSCRIBE_CPP_SRC "${TRANSCRIBE_CPP_SOURCE_DIR}")
    set(TCPP_HAS_GGML_ABORT_HOOK OFF)
    return()
endif()

set(_tcpp_archive "${TRANSCRIBE_CPP_DOWNLOAD_DIR}/transcribe.cpp-${TRANSCRIBE_CPP_COMMIT}.tar.gz")

# Debug and release configure in parallel on a clean tree would otherwise delete each
# other's .part file (review N5). Released when this file's processing ends.
file(MAKE_DIRECTORY "${TRANSCRIBE_CPP_DOWNLOAD_DIR}")
file(LOCK "${TRANSCRIBE_CPP_DOWNLOAD_DIR}/.lock" GUARD FILE TIMEOUT 900 RESULT_VARIABLE _tcpp_lock)
if(NOT _tcpp_lock EQUAL 0)
    message(FATAL_ERROR "transcribe.cpp: could not lock ${TRANSCRIBE_CPP_DOWNLOAD_DIR}/.lock: ${_tcpp_lock}")
endif()

# A kept archive is re-hashed on every configure: a truncated or tampered file is
# discarded and fetched again rather than trusted because of its name.
if(EXISTS "${_tcpp_archive}")
    file(SHA256 "${_tcpp_archive}" _tcpp_have)
    if(NOT _tcpp_have STREQUAL TRANSCRIBE_CPP_SHA256)
        message(WARNING "transcribe.cpp: kept archive hash ${_tcpp_have} != pin; downloading again")
        file(REMOVE "${_tcpp_archive}")
    endif()
endif()

if(NOT EXISTS "${_tcpp_archive}")
    message(STATUS "transcribe.cpp: downloading ${TRANSCRIBE_CPP_URL}")
    set(_tcpp_part "${_tcpp_archive}.part")
    file(REMOVE "${_tcpp_part}")
    file(DOWNLOAD "${TRANSCRIBE_CPP_URL}" "${_tcpp_part}"
         TLS_VERIFY ON
         INACTIVITY_TIMEOUT 120
         STATUS _tcpp_status)
    list(GET _tcpp_status 0 _tcpp_code)
    if(NOT _tcpp_code EQUAL 0)
        file(REMOVE "${_tcpp_part}")
        message(FATAL_ERROR "transcribe.cpp: download failed: ${_tcpp_status} (${TRANSCRIBE_CPP_URL})")
    endif()
    file(SHA256 "${_tcpp_part}" _tcpp_got)
    if(NOT _tcpp_got STREQUAL TRANSCRIBE_CPP_SHA256)
        file(REMOVE "${_tcpp_part}")
        message(FATAL_ERROR "transcribe.cpp: archive SHA-256 mismatch for ${TRANSCRIBE_CPP_URL}\n"
                            "  expected ${TRANSCRIBE_CPP_SHA256}\n  got      ${_tcpp_got}\n"
                            "Refusing to build from it. If GitHub changed how it generates archives, "
                            "re-verify the commit and update the pin in TranscribeCppSource.cmake.")
    endif()
    file(RENAME "${_tcpp_part}" "${_tcpp_archive}")
endif()

# One local change to the vendored ggml, applied to the extracted tree (never to a
# TRANSCRIBE_CPP_SOURCE_DIR checkout): a process-wide default abort callback for every CPU
# backend ggml creates. transcribe.cpp's own abort hook (`poll_abort`) is polled only
# between chunks and decode steps, and its Parakeet family (Nemotron, SraVaani) runs a
# memo shorter than its long-form threshold as ONE encoder pass with a single check before
# it: a host test aborted 300 ms into a 2.5 s run and got the full transcript back 2.5 s
# later. With this hook ggml checks the callback after every graph node (ggml-cpu.c
# already does, for callbacks set per backend) and the encoder stops within one node.
# transcribe.cpp creates its CPU backends internally (ggml_backend_init_by_type in several
# places), so a per-backend ggml_backend_cpu_set_abort_callback cannot reach them.
#
# Applied with string(REPLACE) on exact anchors; the build fails if an anchor is not found
# exactly once, so a pin bump can never silently drop the hook.
set(TCPP_GGML_ABORT_PATCH_REV "1")
function(_tcpp_replace_once file anchor replacement)
    file(READ "${file}" _content)
    string(FIND "${_content}" "${anchor}" _first)
    string(FIND "${_content}" "${anchor}" _last REVERSE)
    if(_first EQUAL -1 OR NOT _first EQUAL _last)
        message(FATAL_ERROR "transcribe.cpp: abort-hook anchor not found exactly once in ${file}:\n${anchor}")
    endif()
    string(REPLACE "${anchor}" "${replacement}" _content "${_content}")
    file(WRITE "${file}" "${_content}")
endfunction()

function(_tcpp_apply_ggml_abort_hook src)
    set(_f "${src}/ggml/src/ggml-cpu/ggml-cpu.cpp")
    _tcpp_replace_once("${_f}"
"ggml_backend_t ggml_backend_cpu_init(void) {
"
"// Tesseract TranscribeCpp module: process-wide default abort callback for every CPU
// backend (apps/mobile/modules/transcribe-cpp/android/cmake/TranscribeCppSource.cmake).
static std::atomic<ggml_abort_callback> tcpp_default_abort_cb{nullptr};

extern \"C\" void ggml_backend_cpu_set_default_abort_callback(ggml_abort_callback cb) {
    tcpp_default_abort_cb.store(cb, std::memory_order_release);
}

static bool tcpp_default_abort(void * data) {
    const ggml_abort_callback cb = tcpp_default_abort_cb.load(std::memory_order_acquire);
    return cb != nullptr && cb(data);
}

ggml_backend_t ggml_backend_cpu_init(void) {
")
    _tcpp_replace_once("${_f}"
"    ctx->abort_callback      = NULL;
    ctx->abort_callback_data = NULL;
    ctx->use_ref             = false;
"
"    ctx->abort_callback      = tcpp_default_abort;
    ctx->abort_callback_data = NULL;
    ctx->use_ref             = false;
")
    file(READ "${_f}" _content)
    string(FIND "${_content}" "#include <atomic>" _has_atomic)
    if(_has_atomic EQUAL -1)
        string(PREPEND _content "#include <atomic>\n")
        file(WRITE "${_f}" "${_content}")
    endif()
endfunction()

# Extracted once per build tree; the stamp names the verified hash and the hook revision.
set(_tcpp_extract_root "${CMAKE_BINARY_DIR}/transcribe.cpp-src")
set(TRANSCRIBE_CPP_SRC "${_tcpp_extract_root}/transcribe.cpp-${TRANSCRIBE_CPP_COMMIT}")
set(_tcpp_stamp "${_tcpp_extract_root}/.verified-sha256")
set(_tcpp_stamp_want "${TRANSCRIBE_CPP_SHA256}+abort-hook-${TCPP_GGML_ABORT_PATCH_REV}")
set(_tcpp_stamped "")
if(EXISTS "${_tcpp_stamp}")
    file(READ "${_tcpp_stamp}" _tcpp_stamped)
endif()
if(NOT _tcpp_stamped STREQUAL _tcpp_stamp_want OR NOT EXISTS "${TRANSCRIBE_CPP_SRC}/CMakeLists.txt")
    file(REMOVE_RECURSE "${_tcpp_extract_root}")
    file(MAKE_DIRECTORY "${_tcpp_extract_root}")
    file(ARCHIVE_EXTRACT INPUT "${_tcpp_archive}" DESTINATION "${_tcpp_extract_root}")
    if(NOT EXISTS "${TRANSCRIBE_CPP_SRC}/CMakeLists.txt")
        message(FATAL_ERROR "transcribe.cpp: archive did not contain transcribe.cpp-${TRANSCRIBE_CPP_COMMIT}/")
    endif()
    _tcpp_apply_ggml_abort_hook("${TRANSCRIBE_CPP_SRC}")
    file(WRITE "${_tcpp_stamp}" "${_tcpp_stamp_want}")
endif()
set(TCPP_HAS_GGML_ABORT_HOOK ON)
message(STATUS "transcribe.cpp ${TRANSCRIBE_CPP_VERSION} @ ${TRANSCRIBE_CPP_COMMIT} (sha256 verified): ${TRANSCRIBE_CPP_SRC}")
