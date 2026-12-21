# TranscribeCpp: transcribe.cpp (pinned, fetched and SHA-256-checked by
# cmake/TranscribeCppSource.cmake) built for the Android CPU, plus a small JNI shim.
#
# CPU variants. One .so per instruction-set level, like whisper.rn's rnwhisper_v8fp16_va_2;
# TranscribeCppNative.kt reads /proc/cpuinfo and loads the best one the phone supports,
# so a phone without dotprod never executes those instructions:
#
#   libtranscribecpp.so                  -march=armv8-a            every arm64 phone
#   libtranscribecpp_v82_dotprod.so      armv8.2-a+fp16+dotprod    asimddp + fphp/asimdhp
#
# dotprod is what turns on tinyBLAS for Q8_0/Q4_0 on ARM (sgemm.cpp gates
# tinyBLAS_Q0_ARM on __ARM_FEATURE_DOTPROD), so the lab build (armv8.2-a+fp16, no dotprod)
# never ran tinyBLAS for its Q8_0 models.
#
# There is deliberately no +i8mm build (removed 2026-12-10, ADR-0056). With i8mm,
# ggml-cpu.c #undefs GGML_USE_LLAMAFILE under __ARM_FEATURE_MATMUL_INT8, trading tinyBLAS
# for the i8mm kernels. On the Nothing Phone (3a) Pro that was 12% slower for Nemotron 3.5
# and 21% slower for SraVaani than dotprod, with the same transcripts, so it only cost
# ~3.3 MB of APK. scripts/lib/transcribe-cpp-module.test.ts fails if one comes back.
#
# -march only reaches ggml-cpu's sources (ggml's GGML_CPU_ARM_ARCH); transcribe.cpp's own
# code, ggml-base and the ggml registry are compiled identically for every variant. So the
# armv8 sub-build builds everything and the dotprod one builds only ggml-cpu, then each .so
# links its own libggml-cpu.a with the armv8 build's other archives.
cmake_minimum_required(VERSION 3.18)
project(transcribecpp C CXX)

include(ExternalProject)
include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/TranscribeCppSource.cmake)

set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
set(CMAKE_C_FLAGS_RELEASE "-O3 -DNDEBUG" CACHE STRING "" FORCE)
set(CMAKE_CXX_FLAGS_RELEASE "-O3 -DNDEBUG" CACHE STRING "" FORCE)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# variant name -> library name, -march for ggml-cpu. Keep in step with
# TranscribeCppNative.VARIANTS (scripts/lib/transcribe-cpp-module.test.ts checks it).
set(TCPP_VARIANTS armv8 dotprod)
set(TCPP_LIB_armv8 transcribecpp)
set(TCPP_ARCH_armv8 "armv8-a")
set(TCPP_LIB_dotprod transcribecpp_v82_dotprod)
set(TCPP_ARCH_dotprod "armv8.2-a+fp16+dotprod")

# What the sub-builds need to use the same NDK toolchain AGP configured us with.
set(_tcpp_forward
    CMAKE_TOOLCHAIN_FILE ANDROID_ABI ANDROID_PLATFORM ANDROID_NDK ANDROID_STL
    CMAKE_ANDROID_ARCH_ABI CMAKE_ANDROID_NDK CMAKE_SYSTEM_NAME CMAKE_SYSTEM_VERSION
    CMAKE_MAKE_PROGRAM CMAKE_C_COMPILER_LAUNCHER CMAKE_CXX_COMPILER_LAUNCHER)
set(_tcpp_toolchain_args "")
foreach(_v IN LISTS _tcpp_forward)
    if(DEFINED ${_v} AND NOT "${${_v}}" STREQUAL "")
        list(APPEND _tcpp_toolchain_args "-D${_v}=${${_v}}")
    endif()
endforeach()

set(_tcpp_common_args
    ${_tcpp_toolchain_args}
    -DCMAKE_BUILD_TYPE=Release
    "-DCMAKE_C_FLAGS_RELEASE=-O3 -DNDEBUG"
    "-DCMAKE_CXX_FLAGS_RELEASE=-O3 -DNDEBUG"
    # No CMAKE_<LANG>_FLAGS here: setting them would replace the NDK toolchain's own
    # defaults (which already include -ffunction-sections -fdata-sections).
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON
    -DTRANSCRIBE_BUILD_TESTS=OFF
    -DTRANSCRIBE_BUILD_EXAMPLES=OFF
    -DTRANSCRIBE_BUILD_TOOLS=OFF
    -DTRANSCRIBE_INSTALL=OFF
    -DTRANSCRIBE_BUILD_SHARED=OFF
    -DTRANSCRIBE_VULKAN=OFF
    -DTRANSCRIBE_METAL=OFF
    -DGGML_NATIVE=OFF
    -DGGML_OPENMP=OFF)

set(_tcpp_base_bin ${CMAKE_BINARY_DIR}/tcpp-armv8)
set(_tcpp_base_libs
    ${_tcpp_base_bin}/src/libtranscribe.a
    ${_tcpp_base_bin}/ggml/src/libggml.a
    ${_tcpp_base_bin}/ggml/src/libggml-base.a)

find_library(LOG_LIB log)

foreach(_variant IN LISTS TCPP_VARIANTS)
    set(_bin ${CMAKE_BINARY_DIR}/tcpp-${_variant})
    set(_cpu_lib ${_bin}/ggml/src/libggml-cpu.a)
    if(_variant STREQUAL "armv8")
        set(_targets transcribe ggml ggml-base ggml-cpu)
        set(_byproducts ${_tcpp_base_libs} ${_cpu_lib})
    else()
        set(_targets ggml-cpu)
        set(_byproducts ${_cpu_lib})
    endif()
    ExternalProject_Add(tcpp_native_${_variant}
        SOURCE_DIR ${TRANSCRIBE_CPP_SRC}
        BINARY_DIR ${_bin}
        DOWNLOAD_COMMAND ""
        UPDATE_COMMAND ""
        PATCH_COMMAND ""
        INSTALL_COMMAND ""
        CMAKE_ARGS ${_tcpp_common_args} "-DGGML_CPU_ARM_ARCH=${TCPP_ARCH_${_variant}}"
        BUILD_COMMAND ${CMAKE_COMMAND} --build <BINARY_DIR> --target ${_targets}
        BUILD_BYPRODUCTS ${_byproducts})

    set(_lib ${TCPP_LIB_${_variant}})
    set(_gen ${CMAKE_CURRENT_BINARY_DIR}/gen-${_variant})
    file(WRITE ${_gen}/tcpp_build_info.h
"#define TCPP_COMMIT \"${TRANSCRIBE_CPP_COMMIT}\"
#define TCPP_VARIANT \"${_variant} (lib${_lib}.so)\"
#define TCPP_FLAGS \"android ${ANDROID_ABI} Release -O3 ggml-cpu -march=${TCPP_ARCH_${_variant}} GGML_NATIVE=OFF GGML_LLAMAFILE=ON(forced upstream) GGML_OPENMP=OFF static ggml, NDK ${ANDROID_NDK_MAJOR}, ${ANDROID_STL}\"
")

    add_library(${_lib} SHARED
        src/main/cpp/transcribe_cpp_jni.cpp
        src/main/cpp/tcpp_core.cpp)
    add_dependencies(${_lib} tcpp_native_${_variant} tcpp_native_armv8)
    target_include_directories(${_lib} PRIVATE
        src/main/cpp
        ${_gen}
        ${TRANSCRIBE_CPP_SRC}/include
        ${TRANSCRIBE_CPP_SRC}/ggml/include)
    target_compile_definitions(${_lib} PRIVATE TRANSCRIBE_STATIC)
    if(NOT TCPP_HAS_GGML_ABORT_HOOK)
        target_compile_definitions(${_lib} PRIVATE TCPP_NO_GGML_ABORT_HOOK)
    endif()
    target_compile_options(${_lib} PRIVATE -fvisibility=hidden -ffunction-sections -fdata-sections)
    # --exclude-libs keeps the archives' symbols out of the dynamic table, so only the
    # JNI entry points are exported; the group lets the archives refer to each other.
    target_link_options(${_lib} PRIVATE -Wl,--gc-sections -Wl,--exclude-libs,ALL)
    target_link_libraries(${_lib} PRIVATE
        -Wl,--start-group
        ${_tcpp_base_bin}/src/libtranscribe.a
        ${_tcpp_base_bin}/ggml/src/libggml.a
        ${_cpu_lib}
        ${_tcpp_base_bin}/ggml/src/libggml-base.a
        -Wl,--end-group
        ${LOG_LIB} m)
endforeach()
