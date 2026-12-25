// Faster matrix products for the speech engine (v0.40).
//
// Nine tenths of a transcription is multiplying a large weight matrix by the sound, and ggml's code for
// it, as MSVC compiles it, uses a fraction of what the processor can do. The usual remedy: copy a few
// rows of the weights side by side into a small buffer (a panel) that stays in the fastest cache, and take
// every column of the sound through it. That copy costs about as much as one column, so nothing has to be
// converted or kept when the model loads. A 20-second piece takes 40 % less time with AVX2 and less than
// half the time without (2026-12-23).
//
// llamafile_sgemm calls gemm() first (CMakeLists.txt adds the call) and does the rest itself: other
// weight types, odd sizes, a few columns. The 8-bit sums are exact integers, as ggml's are, so only the
// last digits of the float sums differ. `speech-server --check` compares the results with a plain loop.
#include "gemm.h"

#include <stdlib.h>

#include "ggml-cpu-impl.h"
#include "simd-mappings.h"
#include "ggml.h"

namespace {

// Per thread, kept between products.
char * panel_buffer(size_t bytes) {
    struct Buffer {
        char * p    = nullptr;
        size_t size = 0;
        ~Buffer() { _aligned_free(p); }
    };
    static thread_local Buffer buffer;
    if (buffer.size < bytes) {
        _aligned_free(buffer.p);
        buffer.p    = static_cast<char *>(_aligned_malloc(bytes, 64));
        buffer.size = buffer.p ? bytes : 0;
        GGML_ASSERT(buffer.p);
    }
    return buffer.p;
}

// Rows of floats, half or full, side by side: panel[column][row].
template <typename T>
void pack_floats(const T * a, int64_t lda, int rows, int k, float * panel) {
    for (int r = 0; r < rows; ++r) {
        const T * row = a + r * lda;
        for (int i = 0; i < k; ++i) {
            if constexpr (sizeof(T) == 2) panel[i * rows + r] = GGML_CPU_FP16_TO_FP32(row[i]);
            else panel[i * rows + r] = row[i];
        }
    }
}

}  // namespace

bool gemm(int ith, int nth, ggml_threadpool * pool, int64_t m, int64_t n, int64_t k, const void * a, int64_t lda,
          const void * b, int64_t ldb, float * c, int64_t ldc, int atype, int btype) {
    const GemmKernels & kern = gemm_kernels;
    const bool q8 = atype == GGML_TYPE_Q8_0 && btype == GGML_TYPE_Q8_0;
    const bool fp = (atype == GGML_TYPE_F32 || atype == GGML_TYPE_F16) && btype == GGML_TYPE_F32;
    if (!q8 && !fp) return false;
    const int rows = q8 ? kern.q8_rows : kern.f32_rows;
    if (n < 4 || m < rows || m % rows != 0) return false;

    // One job: a few panels, by all columns. `depth` (blocks, or floats) keeps a panel in the first
    // cache and `width` columns of that depth in the second.
    const int64_t panels = m / rows;
    const int64_t per    = panels >= 32 * nth ? 8 : panels >= 8 * nth ? 4 : 1;
    const int64_t jobs   = (panels + per - 1) / per;
    const int64_t depth  = q8 ? 32 : 256;
    const int64_t width  = 240;
    const size_t  bytes  = q8 ? static_cast<size_t>(depth) * kern.q8_block : static_cast<size_t>(depth) * rows * sizeof(float);

    if (ith == 0) ggml_threadpool_chunk_set(pool, nth);
    ggml_barrier(pool);
    char * buffer = panel_buffer(bytes * per);
    for (int64_t job = ith; job < jobs; job = ggml_threadpool_chunk_add(pool, 1)) {
        const int64_t p0 = job * per, count = panels - p0 < per ? panels - p0 : per;
        for (int64_t l = 0; l < k; l += depth) {
            const int d = static_cast<int>(k - l < depth ? k - l : depth);
            for (int64_t p = 0; p < count; ++p) {
                const int64_t row = (p0 + p) * rows;
                char *        out = buffer + p * bytes;
                if (q8) kern.q8_pack(static_cast<const GemmQ8 *>(a) + row * lda + l, lda, d, out);
                else if (atype == GGML_TYPE_F16) pack_floats(static_cast<const ggml_fp16_t *>(a) + row * lda + l, lda, rows, d, reinterpret_cast<float *>(out));
                else pack_floats(static_cast<const float *>(a) + row * lda + l, lda, rows, d, reinterpret_cast<float *>(out));
            }
            for (int64_t j = 0; j < n; j += width) {
                const int w = static_cast<int>(n - j < width ? n - j : width);
                for (int64_t p = 0; p < count; ++p) {
                    float * out = c + j * ldc + (p0 + p) * rows;
                    if (q8) kern.q8(d, buffer + p * bytes, static_cast<const GemmQ8 *>(b) + j * ldb + l, ldb, w, out, ldc, l == 0);
                    else kern.f32(d, reinterpret_cast<const float *>(buffer + p * bytes), static_cast<const float *>(b) + j * ldb + l, ldb, w, out, ldc, l == 0);
                }
            }
        }
    }
    ggml_barrier(pool);
    return true;
}
