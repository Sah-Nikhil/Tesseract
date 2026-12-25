# speech-server: the phone's speech engine (transcribe.cpp) as a local HTTP server for the desktop.
#
# Links the phone module's own tcpp_core.cpp against the same pinned, SHA-256-checked
# transcribe.cpp source, and takes whisper-server's POST /inference request, so the desktop's
# supervisor and request code work with it unchanged.
#
# The installer ships two builds of it (v0.40), and the app picks one by what the processor has:
#
#   SPEECH_SERVER_CPU=avx2   speech-server-avx2.exe   AVX2, FMA, F16C, BMI2 (Intel 2013+, AMD 2015+)
#   SPEECH_SERVER_CPU=x64    speech-server-x64.exe    up to SSE3, any PC with 64-bit Windows 10 or 11
#
# `bun scripts/build-speech-server.ts` builds, checks and places both; use it rather than CMake by
# hand. One build tree holds one variant, because ggml's instruction options are per tree:
#
#   cmake -S apps/desktop/native/speech-server -B <build>/avx2 -A x64 -DSPEECH_SERVER_CPU=avx2
#   cmake --build <build>/avx2 --config Release --target speech-server
#   speech-server-avx2 -m <model.gguf> --host 127.0.0.1 --port 51740
#
# CPU only as shipped. -DSPEECH_SERVER_VULKAN=ON runs the model on the GPU (needs the Vulkan SDK to
# build, only the driver to run); the build script refuses such an exe, it is for experiments.
cmake_minimum_required(VERSION 3.18)
project(tesseract_speech_server C CXX)

set(TCPP_MODULE ${CMAKE_CURRENT_SOURCE_DIR}/../../../mobile/modules/transcribe-cpp)
set(TCPP_CPP ${TCPP_MODULE}/android/src/main/cpp)
include(${TCPP_MODULE}/android/cmake/TranscribeCppSource.cmake)

set(CMAKE_CXX_STANDARD 17)
if(MSVC)
    # The C and C++ runtime inside the exe, for every target below (ggml and transcribe.cpp too): a
    # PC without the Visual C++ redistributable has no vcruntime140.dll or msvcp140.dll.
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
    add_compile_options(/utf-8 /MP)
endif()

# Never the build machine's own instruction set: GGML_NATIVE made an exe that ran on the PC it was
# built on and died with an illegal instruction elsewhere. Every option is named, so a new ggml
# default cannot switch one on.
set(SPEECH_SERVER_CPU "avx2" CACHE STRING "Processor the exe is for: avx2 or x64")
set_property(CACHE SPEECH_SERVER_CPU PROPERTY STRINGS avx2 x64)
if(SPEECH_SERVER_CPU STREQUAL "avx2")
    set(_avx2 ON)
elseif(SPEECH_SERVER_CPU STREQUAL "x64")
    set(_avx2 OFF)
else()
    message(FATAL_ERROR "SPEECH_SERVER_CPU must be avx2 or x64, not \"${SPEECH_SERVER_CPU}\"")
endif()
foreach(_flag SSE42 AVX AVX2 FMA F16C BMI2)
    set(GGML_${_flag} ${_avx2} CACHE BOOL "" FORCE)
endforeach()
foreach(_flag NATIVE AVX_VNNI AVX512 AVX512_VBMI AVX512_VNNI AVX512_BF16 AMX_TILE AMX_INT8 AMX_BF16 OPENMP)
    set(GGML_${_flag} OFF CACHE BOOL "" FORCE)
endforeach()

set(TRANSCRIBE_USE_OPENMP     OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_SHARED   OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TESTS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TOOLS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_INSTALL        OFF CACHE BOOL "" FORCE)
option(SPEECH_SERVER_VULKAN "Run the model on the GPU through Vulkan" OFF)
set(TRANSCRIBE_VULKAN ${SPEECH_SERVER_VULKAN} CACHE BOOL "" FORCE)

# ggml's matrix products go through gemm.cpp first, which is about twice as fast. One call added to this
# build's own copy of the source, once.
set(_sgemm ${TRANSCRIBE_CPP_SRC}/ggml/src/ggml-cpu/llamafile/sgemm.cpp)
file(READ ${_sgemm} _source)
if(NOT _source MATCHES "/gemm\\.h")
    set(_at "    if (Ctype != GGML_TYPE_F32)
        return false;

    switch (Atype) {
")
    string(FIND "${_source}" "${_at}" _first)
    string(FIND "${_source}" "${_at}" _last REVERSE)
    if(_first EQUAL -1 OR NOT _first EQUAL _last)
        message(FATAL_ERROR "llamafile_sgemm does not start as this build expects, once, in ${_sgemm}")
    endif()
    string(REPLACE "${_at}" "    if (Ctype != GGML_TYPE_F32)
        return false;

    // Tesseract, apps/desktop/native/speech-server/gemm.cpp
    if (gemm(params->ith, params->nth, params->threadpool, m, n, k, A, lda, B, ldb, static_cast<float *>(C), ldc, Atype, Btype))
        return true;

    switch (Atype) {
" _source "${_source}")
    # Beside ggml's own includes: the licence comment at the top stays as it is.
    string(REPLACE "#include \"sgemm.h\"" "#include \"${CMAKE_CURRENT_SOURCE_DIR}/gemm.h\"\n#include \"sgemm.h\"" _source "${_source}")
    file(WRITE ${_sgemm} "${_source}")
endif()

add_subdirectory(${TRANSCRIBE_CPP_SRC} transcribe)
# As in the phone module's host build: upstream's include path assumes it is the top project.
target_include_directories(transcribe PUBLIC ${TRANSCRIBE_CPP_SRC}/include)

if(SPEECH_SERVER_CPU STREQUAL "avx2")
    set(_gemm gemm_avx2.cpp)
else()
    set(_gemm gemm_sse.cpp)
endif()
target_sources(ggml-cpu PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/gemm.cpp ${CMAKE_CURRENT_SOURCE_DIR}/${_gemm})

if(MSVC AND SPEECH_SERVER_CPU STREQUAL "x64")
    # MSVC never says that the processor has these, so ggml takes them for missing. SSE3 is in every
    # processor that runs 64-bit Windows 10: that needs cmpxchg16b, which none got before SSE3.
    target_compile_definitions(ggml-cpu PRIVATE __SSE__ __SSE2__ __SSE3__)
endif()

# cpp-httplib (MIT), one header, pinned by hash. Its licence text is pinned by the same version in
# scripts/licences/upstream/.
set(HTTPLIB_VERSION "0.20.1")
set(HTTPLIB_DIR ${CMAKE_CURRENT_BINARY_DIR}/httplib)
file(DOWNLOAD https://raw.githubusercontent.com/yhirose/cpp-httplib/v${HTTPLIB_VERSION}/httplib.h
     ${HTTPLIB_DIR}/httplib.h TLS_VERIFY ON EXPECTED_HASH SHA256=7d3f813d05dad23b9c66eb6d9c1ff3d66f6acfaf6e5900ce960f7990e78079ea)

file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/gen/tcpp_build_info.h
"#define TCPP_COMMIT \"${TRANSCRIBE_CPP_COMMIT}\"
#define TCPP_VARIANT \"desktop-${SPEECH_SERVER_CPU}\"
#define TCPP_FLAGS \"desktop x86_64 Release CPU=${SPEECH_SERVER_CPU} VULKAN=${SPEECH_SERVER_VULKAN}\"
")

# The GPU build compiles a copy of tcpp_core.cpp that asks for Vulkan. The phone's file itself must
# not change for this: its hash is part of the phone engine's measured identity
# (packages/shared/src/speech-setup.ts), so an edit would void the phone's results.
set(TCPP_CORE ${TCPP_CPP}/tcpp_core.cpp)
if(SPEECH_SERVER_VULKAN)
    file(READ ${TCPP_CORE} _core)
    string(REPLACE "lp.backend = TRANSCRIBE_BACKEND_CPU;" "lp.backend = TRANSCRIBE_BACKEND_VULKAN;" _gpu "${_core}")
    if(_gpu STREQUAL _core)
        message(FATAL_ERROR "tcpp_core.cpp no longer sets TRANSCRIBE_BACKEND_CPU where the GPU build expects it")
    endif()
    set(TCPP_CORE ${CMAKE_CURRENT_BINARY_DIR}/gen/tcpp_core_vulkan.cpp)
    file(WRITE ${TCPP_CORE} "${_gpu}")
endif()

add_executable(speech-server main.cpp ${TCPP_CORE})
set_target_properties(speech-server PROPERTIES OUTPUT_NAME speech-server-${SPEECH_SERVER_CPU})
target_include_directories(speech-server PRIVATE ${TCPP_CPP} ${TRANSCRIBE_CPP_SRC}/ggml/include
                           ${CMAKE_CURRENT_BINARY_DIR}/gen ${HTTPLIB_DIR})
target_link_libraries(speech-server PRIVATE transcribe ggml ggml-cpu)
if(WIN32)
    target_link_libraries(speech-server PRIVATE ws2_32)
endif()
if(MSVC)
    # Embedded in the exe: paths are UTF-8, so a Windows user name in any script works.
    target_sources(speech-server PRIVATE speech-server.manifest)
    # The build script reads the map to know every library the exe was linked from.
    target_link_options(speech-server PRIVATE "/MAP:${CMAKE_CURRENT_BINARY_DIR}/speech-server.map")
endif()
if(NOT TCPP_HAS_GGML_ABORT_HOOK)
    target_compile_definitions(speech-server PRIVATE TCPP_NO_GGML_ABORT_HOOK)
endif()
find_package(Threads REQUIRED)
target_link_libraries(speech-server PRIVATE Threads::Threads)
