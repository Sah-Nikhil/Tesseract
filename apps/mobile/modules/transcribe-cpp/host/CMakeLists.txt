# Host (Linux/WSL x86_64) check build for the TranscribeCpp module. Links the module's own
# tcpp_core.cpp and tcpp_utf8.h against the same pinned, SHA-256-checked transcribe.cpp
# source the Android build uses (../android/cmake/TranscribeCppSource.cmake), so a host
# run exercises the code the APK ships, just compiled for x86.
#
#   cmake -S apps/mobile/modules/transcribe-cpp/host -B <build> -G Ninja
#   cmake --build <build> --target tcpp_host tcpp_utf8_test tcpp_lines_test tcpp_wav_test
#   <build>/tcpp_utf8_test && <build>/tcpp_lines_test
#   <build>/tcpp_wav_test <repo>/scripts/lib/fixtures/crashed-recording.wav
#   <build>/tcpp_host <model.gguf> <audio.wav> [threads] [language] [--abort-after-ms N]
cmake_minimum_required(VERSION 3.18)
project(transcribecpp_host C CXX)

include(${CMAKE_CURRENT_SOURCE_DIR}/../android/cmake/TranscribeCppSource.cmake)

set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
set(CMAKE_CXX_STANDARD 17)
set(TRANSCRIBE_BUILD_TESTS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TOOLS    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_INSTALL        OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_VULKAN         OFF CACHE BOOL "" FORCE)

add_subdirectory(${TRANSCRIBE_CPP_SRC} transcribe)
# Upstream exports its headers as ${CMAKE_SOURCE_DIR}/include, which points at this project
# when transcribe.cpp is a subdirectory; add the real path instead of patching the pin.
target_include_directories(transcribe PUBLIC ${TRANSCRIBE_CPP_SRC}/include)

set(TCPP_CPP ${CMAKE_CURRENT_SOURCE_DIR}/../android/src/main/cpp)
file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/gen/tcpp_build_info.h
"#define TCPP_COMMIT \"${TRANSCRIBE_CPP_COMMIT}\"
#define TCPP_VARIANT \"host\"
#define TCPP_FLAGS \"host x86_64 Release GGML_NATIVE=ON(default) GGML_LLAMAFILE=ON\"
")

add_executable(tcpp_host host_main.cpp ${TCPP_CPP}/tcpp_core.cpp)
target_include_directories(tcpp_host PRIVATE ${TCPP_CPP} ${TRANSCRIBE_CPP_SRC}/ggml/include ${CMAKE_CURRENT_BINARY_DIR}/gen)
target_link_libraries(tcpp_host PRIVATE transcribe ggml-cpu)
if(NOT TCPP_HAS_GGML_ABORT_HOOK)
    target_compile_definitions(tcpp_host PRIVATE TCPP_NO_GGML_ABORT_HOOK)
endif()
find_package(Threads REQUIRED)
target_link_libraries(tcpp_host PRIVATE Threads::Threads)

add_executable(tcpp_utf8_test utf8_test.cpp)
target_include_directories(tcpp_utf8_test PRIVATE ${TCPP_CPP})
add_executable(tcpp_lines_test lines_test.cpp)
target_include_directories(tcpp_lines_test PRIVATE ${TCPP_CPP})
# v0.37: tcpp_wav.h on a real truncated recording (scripts/lib/fixtures/crashed-recording.wav).
add_executable(tcpp_wav_test wav_test.cpp)
target_include_directories(tcpp_wav_test PRIVATE ${TCPP_CPP})
