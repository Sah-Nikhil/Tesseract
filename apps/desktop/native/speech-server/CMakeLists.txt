# speech-server: the phone's speech engine (transcribe.cpp) as a local HTTP server for the desktop.
#
# Links the phone module's own tcpp_core.cpp against the same pinned, SHA-256-checked
# transcribe.cpp source, and takes whisper-server's POST /inference request, so the desktop's
# supervisor and request code work with it unchanged. CPU, or the GPU through Vulkan with
# -DSPEECH_SERVER_VULKAN=ON (needs the Vulkan SDK to build, only the driver to run).
#
#   cmake -S apps/desktop/native/speech-server -B <build> -G "Visual Studio 17 2022" -A x64
#   cmake --build <build> --config Release --target speech-server
#   speech-server -m <model.gguf> --host 127.0.0.1 --port 51740
cmake_minimum_required(VERSION 3.18)
project(tesseract_speech_server C CXX)

set(TCPP_MODULE ${CMAKE_CURRENT_SOURCE_DIR}/../../../mobile/modules/transcribe-cpp)
set(TCPP_CPP ${TCPP_MODULE}/android/src/main/cpp)
include(${TCPP_MODULE}/android/cmake/TranscribeCppSource.cmake)

set(CMAKE_CXX_STANDARD 17)
if(MSVC)
    add_compile_options(/utf-8)
endif()
set(TRANSCRIBE_BUILD_TESTS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TOOLS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_INSTALL        OFF CACHE BOOL "" FORCE)
option(SPEECH_SERVER_VULKAN "Run the model on the GPU through Vulkan" OFF)
set(TRANSCRIBE_VULKAN ${SPEECH_SERVER_VULKAN} CACHE BOOL "" FORCE)

add_subdirectory(${TRANSCRIBE_CPP_SRC} transcribe)
# As in the phone module's host build: upstream's include path assumes it is the top project.
target_include_directories(transcribe PUBLIC ${TRANSCRIBE_CPP_SRC}/include)

# cpp-httplib (MIT), one header, pinned by hash.
set(HTTPLIB_DIR ${CMAKE_CURRENT_BINARY_DIR}/httplib)
file(DOWNLOAD https://raw.githubusercontent.com/yhirose/cpp-httplib/v0.20.1/httplib.h
     ${HTTPLIB_DIR}/httplib.h TLS_VERIFY ON EXPECTED_HASH SHA256=7d3f813d05dad23b9c66eb6d9c1ff3d66f6acfaf6e5900ce960f7990e78079ea)

file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/gen/tcpp_build_info.h
"#define TCPP_COMMIT \"${TRANSCRIBE_CPP_COMMIT}\"
#define TCPP_VARIANT \"desktop\"
#define TCPP_FLAGS \"desktop x86_64 Release GGML_NATIVE=${GGML_NATIVE} VULKAN=${SPEECH_SERVER_VULKAN}\"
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
target_include_directories(speech-server PRIVATE ${TCPP_CPP} ${TRANSCRIBE_CPP_SRC}/ggml/include
                           ${CMAKE_CURRENT_BINARY_DIR}/gen ${HTTPLIB_DIR})
target_link_libraries(speech-server PRIVATE transcribe ggml-cpu)
if(WIN32)
    target_link_libraries(speech-server PRIVATE ws2_32)
endif()
if(NOT TCPP_HAS_GGML_ABORT_HOOK)
    target_compile_definitions(speech-server PRIVATE TCPP_NO_GGML_ABORT_HOOK)
endif()
find_package(Threads REQUIRED)
target_link_libraries(speech-server PRIVATE Threads::Threads)
