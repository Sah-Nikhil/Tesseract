// The inner loops of gemm.cpp for speech-server-avx2.exe: AVX2, FMA and F16C.
#include <immintrin.h>
#include <string.h>

#include "gemm.h"

static const int ROWS = 8;

// Code repeated for up to six columns. A variable per column instead of an array: MSVC keeps arrays of
// registers in memory. COLUMN drops the columns that a kernel for N of them does not have.
#define EACH(X) X(0) X(1) X(2) X(3) X(4) X(5)
#define COLUMN(c) if constexpr (N > c)

// One block of 32 columns: 8 scales, then 8 groups of 4 columns by 8 rows.
static const int Q8_BLOCK = ROWS * 4 + 8 * ROWS * 4;

static void q8_pack(const GemmQ8 * a, int64_t lda, int blocks, void * panel) {
    char * out = static_cast<char *>(panel);
    for (int l = 0; l < blocks; ++l, out += Q8_BLOCK) {
        float * scale = reinterpret_cast<float *>(out);
        int *   v     = reinterpret_cast<int *>(out + ROWS * 4);
        for (int r = 0; r < ROWS; ++r) {
            const GemmQ8 & s = a[r * lda + l];
            scale[r] = _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(s.scale)));
            for (int g = 0; g < 8; ++g) memcpy(&v[g * ROWS + r], &s.v[4 * g], 4);
        }
    }
}

// AVX2 has no signed 8-bit product: it multiplies |a| by b with a's sign. Two such products fit in 16
// bits (2 * 127 * 127), so nothing saturates.
template <int N>
static void q8_columns(int blocks, const char * panel, const GemmQ8 * b, int64_t ldb, float * c, int64_t ldc, bool first) {
#define DECLARE(c) __m256 f##c = _mm256_setzero_ps(); const GemmQ8 * b##c = b + (N > c ? c : 0) * ldb;
    EACH(DECLARE)
#undef DECLARE
    const __m256i ones = _mm256_set1_epi16(1);
    for (int l = 0; l < blocks; ++l, panel += Q8_BLOCK) {
        const __m256 scale = _mm256_loadu_ps(reinterpret_cast<const float *>(panel));
        const char * v = panel + ROWS * 4;
        __m256i i0 = _mm256_setzero_si256(), i1 = i0, i2 = i0, i3 = i0, i4 = i0, i5 = i0;
        for (int g = 0; g < 8; ++g, v += ROWS * 4) {
            const __m256i a = _mm256_loadu_si256(reinterpret_cast<const __m256i *>(v)), abs = _mm256_abs_epi8(a);
#define STEP(c) COLUMN(c) { int t; memcpy(&t, b##c[l].v + 4 * g, 4); \
            i##c = _mm256_add_epi32(i##c, _mm256_madd_epi16(ones, _mm256_maddubs_epi16(abs, _mm256_sign_epi8(_mm256_set1_epi32(t), a)))); }
            EACH(STEP)
#undef STEP
        }
#define FINISH(c) COLUMN(c) f##c = _mm256_fmadd_ps(_mm256_cvtepi32_ps(i##c), _mm256_mul_ps(scale, _mm256_set1_ps(_mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(b##c[l].scale))))), f##c);
        EACH(FINISH)
#undef FINISH
    }
#define WRITE(col) COLUMN(col) { float * to = c + col * ldc; _mm256_storeu_ps(to, first ? f##col : _mm256_add_ps(f##col, _mm256_loadu_ps(to))); }
    EACH(WRITE)
#undef WRITE
}

template <int N>
static void f32_columns(int k, const float * panel, const float * b, int64_t ldb, float * c, int64_t ldc, bool first) {
#define DECLARE(c) __m256 p##c = _mm256_setzero_ps(), q##c = _mm256_setzero_ps(); const float * b##c = b + (N > c ? c : 0) * ldb;
    EACH(DECLARE)
#undef DECLARE
    for (int i = 0; i < k; ++i, panel += 2 * ROWS) {
        const __m256 a0 = _mm256_loadu_ps(panel), a1 = _mm256_loadu_ps(panel + ROWS);
#define STEP(c) COLUMN(c) { const __m256 t = _mm256_set1_ps(b##c[i]); p##c = _mm256_fmadd_ps(a0, t, p##c); q##c = _mm256_fmadd_ps(a1, t, q##c); }
        EACH(STEP)
#undef STEP
    }
#define WRITE(col) COLUMN(col) { float * to = c + col * ldc; \
        _mm256_storeu_ps(to, first ? p##col : _mm256_add_ps(p##col, _mm256_loadu_ps(to))); _mm256_storeu_ps(to + ROWS, first ? q##col : _mm256_add_ps(q##col, _mm256_loadu_ps(to + ROWS))); }
    EACH(WRITE)
#undef WRITE
}

static void q8(int blocks, const void * panel, const GemmQ8 * b, int64_t ldb, int n, float * c, int64_t ldc, bool first) {
    const char * p = static_cast<const char *>(panel);
    int j = 0;
    for (; j + 4 <= n; j += 4) q8_columns<4>(blocks, p, b + j * ldb, ldb, c + j * ldc, ldc, first);
    for (; j + 2 <= n; j += 2) q8_columns<2>(blocks, p, b + j * ldb, ldb, c + j * ldc, ldc, first);
    if (j < n) q8_columns<1>(blocks, p, b + j * ldb, ldb, c + j * ldc, ldc, first);
}

static void f32(int k, const float * panel, const float * b, int64_t ldb, int n, float * c, int64_t ldc, bool first) {
    int j = 0;
    for (; j + 6 <= n; j += 6) f32_columns<6>(k, panel, b + j * ldb, ldb, c + j * ldc, ldc, first);
    for (; j + 2 <= n; j += 2) f32_columns<2>(k, panel, b + j * ldb, ldb, c + j * ldc, ldc, first);
    if (j < n) f32_columns<1>(k, panel, b + j * ldb, ldb, c + j * ldc, ldc, first);
}

extern const GemmKernels gemm_kernels = { ROWS, Q8_BLOCK, q8_pack, q8, 2 * ROWS, f32 };
