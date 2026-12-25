// The inner loops of gemm.cpp for speech-server-x64.exe: SSE2. The weights are widened to 16 bits in the panel, because the oldest
// instruction that multiplies and adds (pmaddwd) takes 16-bit numbers.
#include "gemm.h"

#include <emmintrin.h>
#include <string.h>

#include "ggml-cpu-impl.h"
#include "simd-mappings.h"

static const int ROWS     = 8;
static const int Q8_BLOCK = ROWS * 4 + 32 * ROWS * 2;  // 8 scales, then 16 pairs of columns by 8 rows

static void q8_pack(const GemmQ8 * a, int64_t lda, int blocks, void * panel) {
    char * out = static_cast<char *>(panel);
    for (int l = 0; l < blocks; ++l, out += Q8_BLOCK) {
        float *   scale = reinterpret_cast<float *>(out);
        int16_t * v     = reinterpret_cast<int16_t *>(out + ROWS * 4);
        for (int r = 0; r < ROWS; ++r) {
            const GemmQ8 & s = a[r * lda + l];
            scale[r] = GGML_CPU_FP16_TO_FP32(s.scale);
            for (int i = 0; i < 32; ++i) v[(i / 2) * 2 * ROWS + 2 * r + (i & 1)] = s.v[i];
        }
    }
}

static void q8_column(int blocks, const char * panel, const GemmQ8 * b, float * c, bool first) {
    __m128 f0 = _mm_setzero_ps(), f1 = f0;
    for (int l = 0; l < blocks; ++l, panel += Q8_BLOCK) {
        const __m128i * v = reinterpret_cast<const __m128i *>(panel + ROWS * 4);
        __m128i i0 = _mm_setzero_si128(), i1 = i0;
        for (int half = 0; half < 2; ++half) {
            const __m128i x = _mm_loadu_si128(reinterpret_cast<const __m128i *>(b[l].v) + half);
            // Unpacking a byte with itself and shifting right by 8 widens it with its sign.
            __m128i w = _mm_srai_epi16(_mm_unpacklo_epi8(x, x), 8);
            for (int part = 0; part < 2; ++part, v += 8) {
#define PAIR(p) { const __m128i t = _mm_shuffle_epi32(w, p * 0x55); \
                i0 = _mm_add_epi32(i0, _mm_madd_epi16(t, v[2 * p])); i1 = _mm_add_epi32(i1, _mm_madd_epi16(t, v[2 * p + 1])); }
                PAIR(0) PAIR(1) PAIR(2) PAIR(3)
#undef PAIR
                w = _mm_srai_epi16(_mm_unpackhi_epi8(x, x), 8);
            }
        }
        const float * scale = reinterpret_cast<const float *>(panel);
        const __m128  s     = _mm_set1_ps(GGML_CPU_FP16_TO_FP32(b[l].scale));
        f0 = _mm_add_ps(f0, _mm_mul_ps(_mm_cvtepi32_ps(i0), _mm_mul_ps(s, _mm_load_ps(scale))));
        f1 = _mm_add_ps(f1, _mm_mul_ps(_mm_cvtepi32_ps(i1), _mm_mul_ps(s, _mm_load_ps(scale + 4))));
    }
    _mm_storeu_ps(c, first ? f0 : _mm_add_ps(f0, _mm_loadu_ps(c)));
    _mm_storeu_ps(c + 4, first ? f1 : _mm_add_ps(f1, _mm_loadu_ps(c + 4)));
}

static void q8(int blocks, const void * panel, const GemmQ8 * b, int64_t ldb, int n, float * c, int64_t ldc, bool first) {
    for (int j = 0; j < n; ++j) q8_column(blocks, static_cast<const char *>(panel), b + j * ldb, c + j * ldc, first);
}

// Four columns at a time, or one.
template <int N>
static void f32_columns(int k, const float * panel, const float * b, int64_t ldb, float * c, int64_t ldc, bool first) {
#define EACH(X) X(0) X(1) X(2) X(3)
#define DECLARE(c) __m128 p##c = _mm_setzero_ps(), q##c = p##c; const float * b##c = b + (N > c ? c : 0) * ldb;
    EACH(DECLARE)
    for (int i = 0; i < k; ++i, panel += ROWS) {
        const __m128 a0 = _mm_load_ps(panel), a1 = _mm_load_ps(panel + 4);
#define STEP(c) if constexpr (N > c) { const __m128 t = _mm_set1_ps(b##c[i]); \
            p##c = _mm_add_ps(p##c, _mm_mul_ps(a0, t)); q##c = _mm_add_ps(q##c, _mm_mul_ps(a1, t)); }
        EACH(STEP)
    }
#define WRITE(col) if constexpr (N > col) { float * to = c + col * ldc; \
        _mm_storeu_ps(to, first ? p##col : _mm_add_ps(p##col, _mm_loadu_ps(to))); \
        _mm_storeu_ps(to + 4, first ? q##col : _mm_add_ps(q##col, _mm_loadu_ps(to + 4))); }
    EACH(WRITE)
}

static void f32(int k, const float * panel, const float * b, int64_t ldb, int n, float * c, int64_t ldc, bool first) {
    int j = 0;
    for (; j + 4 <= n; j += 4) f32_columns<4>(k, panel, b + j * ldb, ldb, c + j * ldc, ldc, first);
    for (; j < n; ++j) f32_columns<1>(k, panel, b + j * ldb, ldb, c + j * ldc, ldc, first);
}

extern const GemmKernels gemm_kernels = { ROWS, Q8_BLOCK, q8_pack, q8, ROWS, f32 };
