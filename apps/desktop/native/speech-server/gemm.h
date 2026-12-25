// Matrix products for the speech engine, in place of ggml's. gemm.cpp says why.
#pragma once
#include <stdint.h>

// ggml's block of 32 8-bit weights: a half-precision scale, then the values (-127 to 127).
struct GemmQ8 {
    uint16_t scale;
    int8_t   v[32];
};
static_assert(sizeof(GemmQ8) == 34, "ggml's block_q8_0");

// The innermost loops for one instruction set. A panel is `rows` rows of the left matrix, reordered so
// that one register holds the same few columns of several rows.
struct GemmKernels {
    int q8_rows;
    int q8_block;  // panel bytes for one block of 32 columns
    void (*q8_pack)(const GemmQ8 * a, int64_t lda, int blocks, void * panel);
    // Multiplies a panel by `n` columns, `ldb` blocks apart. Adds to `c` unless `first`.
    void (*q8)(int blocks, const void * panel, const GemmQ8 * b, int64_t ldb, int n, float * c, int64_t ldc, bool first);
    int f32_rows;
    void (*f32)(int k, const float * panel, const float * b, int64_t ldb, int n, float * c, int64_t ldc, bool first);
};

// From gemm_avx2.cpp or gemm_sse.cpp, whichever is in this exe.
extern const GemmKernels gemm_kernels;

struct ggml_threadpool;

// Called by every thread of the pool, from llamafile_sgemm and with its arguments. False when this shape
// or type is not handled here; nothing is written then.
bool gemm(int ith, int nth, ggml_threadpool * pool, int64_t m, int64_t n, int64_t k, const void * a, int64_t lda,
          const void * b, int64_t ldb, float * c, int64_t ldc, int atype, int btype);
