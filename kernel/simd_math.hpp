#pragma once
// Portable 2-wide binary64 (f64x2) SIMD helpers for WASM SIMD128, x86 SSE2,
// and freestanding scalar fallback (-nostdlib safe, -fpack-struct=4 safe).
// Always uses unaligned loads/stores so 4-byte-packed structs work safely.
#include "opt_config.hpp"

#if REASITIC_OPT_SIMD && defined(__wasm_simd128__)
#define REASITIC_SIMD_WASM 1
#define REASITIC_SIMD_SSE2 0
#pragma pack(push, 8)
#include <wasm_simd128.h>
#pragma pack(pop)
#elif REASITIC_OPT_SIMD && defined(__SSE2__)
#define REASITIC_SIMD_WASM 0
#define REASITIC_SIMD_SSE2 1
#pragma pack(push, 8)
#include <emmintrin.h>
#pragma pack(pop)
#else
#define REASITIC_SIMD_WASM 0
#define REASITIC_SIMD_SSE2 0
#endif

namespace reasitic {
namespace simd {

#if REASITIC_SIMD_WASM
using f64x2 = v128_t;

/// Initialize both lanes to zero.
inline f64x2 f64x2_zero() {
    return wasm_f64x2_const(0.0, 0.0);
}

/// Broadcast one double to both lanes.
inline f64x2 f64x2_splat(double x) {
    return wasm_f64x2_splat(x);
}

/// Pack the low and high values into a vector.
inline f64x2 f64x2_set(double lo, double hi) {
    return wasm_f64x2_make(lo, hi);
}

/// Load two adjacent doubles.
inline f64x2 f64x2_load(const double* p) {
    return wasm_v128_load(p);
}

/// Store both lanes to adjacent doubles.
inline void f64x2_store(double* p, f64x2 v) {
    wasm_v128_store(p, v);
}

/// Extract the low lane.
inline double f64x2_lo(f64x2 v) {
    return wasm_f64x2_extract_lane(v, 0);
}

/// Extract the high lane.
inline double f64x2_hi(f64x2 v) {
    return wasm_f64x2_extract_lane(v, 1);
}

/// Add corresponding lanes.
inline f64x2 f64x2_add(f64x2 a, f64x2 b) {
    return wasm_f64x2_add(a, b);
}

/// Subtract corresponding lanes.
inline f64x2 f64x2_sub(f64x2 a, f64x2 b) {
    return wasm_f64x2_sub(a, b);
}

/// Multiply corresponding lanes.
inline f64x2 f64x2_mul(f64x2 a, f64x2 b) {
    return wasm_f64x2_mul(a, b);
}

/// Divide corresponding lanes.
inline f64x2 f64x2_div(f64x2 a, f64x2 b) {
    return wasm_f64x2_div(a, b);
}

/// Take the square root of each lane.
inline f64x2 f64x2_sqrt(f64x2 a) {
    return wasm_f64x2_sqrt(a);
}

/// Exchange the two lanes.
inline f64x2 f64x2_swap(f64x2 a) {
    return wasm_i64x2_shuffle(a, a, 1, 0);
}

/// Broadcast the low lane.
inline f64x2 f64x2_dup_lo(f64x2 a) {
    return wasm_i64x2_shuffle(a, a, 0, 0);
}

/// Broadcast the high lane.
inline f64x2 f64x2_dup_hi(f64x2 a) {
    return wasm_i64x2_shuffle(a, a, 1, 1);
}
#elif REASITIC_SIMD_SSE2
using f64x2 = __m128d;

/// Initialize both lanes to zero.
inline f64x2 f64x2_zero() {
    return _mm_setzero_pd();
}

/// Broadcast one double to both lanes.
inline f64x2 f64x2_splat(double x) {
    return _mm_set1_pd(x);
}

/// Pack the low and high values into a vector.
inline f64x2 f64x2_set(double lo, double hi) {
    return _mm_set_pd(hi, lo);
}

/// Load two adjacent doubles.
inline f64x2 f64x2_load(const double* p) {
    return _mm_loadu_pd(p);
}

/// Store both lanes to adjacent doubles.
inline void f64x2_store(double* p, f64x2 v) {
    _mm_storeu_pd(p, v);
}

/// Extract the low lane.
inline double f64x2_lo(f64x2 v) {
    return _mm_cvtsd_f64(v);
}

/// Extract the high lane.
inline double f64x2_hi(f64x2 v) {
    return _mm_cvtsd_f64(_mm_unpackhi_pd(v, v));
}

/// Add corresponding lanes.
inline f64x2 f64x2_add(f64x2 a, f64x2 b) {
    return _mm_add_pd(a, b);
}

/// Subtract corresponding lanes.
inline f64x2 f64x2_sub(f64x2 a, f64x2 b) {
    return _mm_sub_pd(a, b);
}

/// Multiply corresponding lanes.
inline f64x2 f64x2_mul(f64x2 a, f64x2 b) {
    return _mm_mul_pd(a, b);
}

/// Divide corresponding lanes.
inline f64x2 f64x2_div(f64x2 a, f64x2 b) {
    return _mm_div_pd(a, b);
}

/// Take the square root of each lane.
inline f64x2 f64x2_sqrt(f64x2 a) {
    return _mm_sqrt_pd(a);
}

/// Exchange the two lanes.
inline f64x2 f64x2_swap(f64x2 a) {
    return _mm_shuffle_pd(a, a, 1);
}

/// Broadcast the low lane.
inline f64x2 f64x2_dup_lo(f64x2 a) {
    return _mm_unpacklo_pd(a, a);
}

/// Broadcast the high lane.
inline f64x2 f64x2_dup_hi(f64x2 a) {
    return _mm_unpackhi_pd(a, a);
}
#else
struct f64x2 {
    double lo, hi;
};

/// Initialize both lanes to zero.
inline f64x2 f64x2_zero() {
    return {0.0, 0.0};
}

/// Broadcast one double to both lanes.
inline f64x2 f64x2_splat(double x) {
    return {x, x};
}

/// Pack the low and high values into a vector.
inline f64x2 f64x2_set(double lo, double hi) {
    return {lo, hi};
}

/// Load two adjacent doubles.
inline f64x2 f64x2_load(const double* p) {
    return {p[0], p[1]};
}

/// Store both lanes to adjacent doubles.
inline void f64x2_store(double* p, f64x2 v) {
    p[0] = v.lo;
    p[1] = v.hi;
}

/// Extract the low lane.
inline double f64x2_lo(f64x2 v) {
    return v.lo;
}

/// Extract the high lane.
inline double f64x2_hi(f64x2 v) {
    return v.hi;
}

/// Add corresponding lanes.
inline f64x2 f64x2_add(f64x2 a, f64x2 b) {
    return {a.lo + b.lo, a.hi + b.hi};
}

/// Subtract corresponding lanes.
inline f64x2 f64x2_sub(f64x2 a, f64x2 b) {
    return {a.lo - b.lo, a.hi - b.hi};
}

/// Multiply corresponding lanes.
inline f64x2 f64x2_mul(f64x2 a, f64x2 b) {
    return {a.lo * b.lo, a.hi * b.hi};
}

/// Divide corresponding lanes.
inline f64x2 f64x2_div(f64x2 a, f64x2 b) {
    return {a.lo / b.lo, a.hi / b.hi};
}

/// Take the square root of each lane.
inline f64x2 f64x2_sqrt(f64x2 a) {
    return {__builtin_sqrt(a.lo), __builtin_sqrt(a.hi)};
}

/// Exchange the two lanes.
inline f64x2 f64x2_swap(f64x2 a) {
    return {a.hi, a.lo};
}

/// Broadcast the low lane.
inline f64x2 f64x2_dup_lo(f64x2 a) {
    return {a.lo, a.lo};
}

/// Broadcast the high lane.
inline f64x2 f64x2_dup_hi(f64x2 a) {
    return {a.hi, a.hi};
}
#endif

/// Prepare complex scalar t = (tr, ti) for fast SIMD complex multiply/FMA:
///   t_rr = [tr, tr], t_ii = [-ti, ti]
///   t * [xr, xi] = t_rr * [xr, xi] + t_ii * [xi, xr] = [tr*xr - ti*xi, tr*xi + ti*xr]
/// Note: (-ti)*xi is IEEE-754 bit-identical to -(ti*xi) under -ffp-contract=off.
inline void c_prep_mul(double tr, double ti, f64x2& t_rr, f64x2& t_ii) {
    t_rr = f64x2_splat(tr);
    t_ii = f64x2_set(-ti, ti);
}

/// Apply precomputed factors to a packed complex value.
inline f64x2 c_mul_prepped(f64x2 t_rr, f64x2 t_ii, f64x2 x) {
    return f64x2_add(f64x2_mul(t_rr, x), f64x2_mul(t_ii, f64x2_swap(x)));
}

/// Multiply two packed real and imaginary pairs.
inline f64x2 c_mul(f64x2 a, f64x2 b) {
    const f64x2 sign = f64x2_set(-1.0, 1.0);
    const f64x2 p1 = f64x2_mul(f64x2_dup_lo(a), b);
    const f64x2 p2 = f64x2_mul(f64x2_mul(f64x2_dup_hi(a), sign), f64x2_swap(b));
    return f64x2_add(p1, p2);
}

/// Add a prepared complex product to the accumulator.
inline f64x2 c_fma(f64x2 acc, f64x2 t_rr, f64x2 t_ii, f64x2 x) {
    return f64x2_add(acc, c_mul_prepped(t_rr, t_ii, x));
}

/// Subtract a prepared complex product from the accumulator.
inline f64x2 c_fnma(f64x2 acc, f64x2 t_rr, f64x2 t_ii, f64x2 x) {
    return f64x2_sub(acc, c_mul_prepped(t_rr, t_ii, x));
}

/// Contiguous complex vector scale: x[i] *= (tr, ti) for i in [0, n)
inline void zscal_contig(int n, double tr, double ti, double* x) {
    f64x2 t_rr, t_ii;
    c_prep_mul(tr, ti, t_rr, t_ii);
    int i = 0;
    for (; i + 1 < n; i += 2) {
        const f64x2 x0 = f64x2_load(x + 2 * i);
        const f64x2 x1 = f64x2_load(x + 2 * i + 2);
        f64x2_store(x + 2 * i, c_mul_prepped(t_rr, t_ii, x0));
        f64x2_store(x + 2 * i + 2, c_mul_prepped(t_rr, t_ii, x1));
    }
    for (; i < n; ++i) {
        f64x2_store(x + 2 * i, c_mul_prepped(t_rr, t_ii, f64x2_load(x + 2 * i)));
    }
}

/// Contiguous complex AXPY: y[i] += (tr, ti) * x[i] for i in [0, n)
inline void zaxpy_contig(int n, double tr, double ti, const double* x, double* y) {
    f64x2 t_rr, t_ii;
    c_prep_mul(tr, ti, t_rr, t_ii);
    int i = 0;
    for (; i + 1 < n; i += 2) {
        const f64x2 y0 = f64x2_load(y + 2 * i);
        const f64x2 y1 = f64x2_load(y + 2 * i + 2);
        const f64x2 x0 = f64x2_load(x + 2 * i);
        const f64x2 x1 = f64x2_load(x + 2 * i + 2);
        f64x2_store(y + 2 * i, c_fma(y0, t_rr, t_ii, x0));
        f64x2_store(y + 2 * i + 2, c_fma(y1, t_rr, t_ii, x1));
    }
    for (; i < n; ++i) {
        const f64x2 y0 = f64x2_load(y + 2 * i);
        const f64x2 x0 = f64x2_load(x + 2 * i);
        f64x2_store(y + 2 * i, c_fma(y0, t_rr, t_ii, x0));
    }
}

/// Fused 2-column complex AXPY: y[i] += t0*x0[i] + t1*x1[i] for i in [0, n)
inline void zaxpy2_contig(int n, double t0r, double t0i, const double* x0, double t1r, double t1i,
                          const double* x1, double* y) {
    f64x2 t0_rr, t0_ii, t1_rr, t1_ii;
    c_prep_mul(t0r, t0i, t0_rr, t0_ii);
    c_prep_mul(t1r, t1i, t1_rr, t1_ii);
    for (int i = 0; i < n; ++i) {
        f64x2 acc = f64x2_load(y + 2 * i);
        acc = c_fma(acc, t0_rr, t0_ii, f64x2_load(x0 + 2 * i));
        acc = c_fma(acc, t1_rr, t1_ii, f64x2_load(x1 + 2 * i));
        f64x2_store(y + 2 * i, acc);
    }
}

/// Fused 4-column complex AXPY: y[i] += sum_{k=0..3} t_k * x_k[i]
inline void zaxpy4_contig(int n, double t0r, double t0i, const double* x0, double t1r, double t1i,
                          const double* x1, double t2r, double t2i, const double* x2, double t3r,
                          double t3i, const double* x3, double* y) {
#if REASITIC_SIMD_WASM || defined(__x86_64__) || defined(__aarch64__)
    f64x2 t0_rr, t0_ii, t1_rr, t1_ii, t2_rr, t2_ii, t3_rr, t3_ii;
    c_prep_mul(t0r, t0i, t0_rr, t0_ii);
    c_prep_mul(t1r, t1i, t1_rr, t1_ii);
    c_prep_mul(t2r, t2i, t2_rr, t2_ii);
    c_prep_mul(t3r, t3i, t3_rr, t3_ii);
    for (int i = 0; i < n; ++i) {
        f64x2 acc = f64x2_load(y + 2 * i);
        acc = c_fma(acc, t0_rr, t0_ii, f64x2_load(x0 + 2 * i));
        acc = c_fma(acc, t1_rr, t1_ii, f64x2_load(x1 + 2 * i));
        acc = c_fma(acc, t2_rr, t2_ii, f64x2_load(x2 + 2 * i));
        acc = c_fma(acc, t3_rr, t3_ii, f64x2_load(x3 + 2 * i));
        f64x2_store(y + 2 * i, acc);
    }
#else
    // i386 SSE2 only has 8 XMM registers; split into two 2-column passes to avoid spills.
    zaxpy2_contig(n, t0r, t0i, x0, t1r, t1i, x1, y);
    zaxpy2_contig(n, t2r, t2i, x2, t3r, t3i, x3, y);
#endif
}

/// Contiguous unconjugated complex dot product: sum_{i=0..n-1} x[i] * y[i]
inline void zdotu_contig(int n, const double* x, const double* y, double& out_r, double& out_i) {
    f64x2 acc = f64x2_zero();
    for (int i = 0; i < n; ++i) {
        acc = f64x2_add(acc, c_mul(f64x2_load(x + 2 * i), f64x2_load(y + 2 * i)));
    }
    out_r = f64x2_lo(acc);
    out_i = f64x2_hi(acc);
}

} // namespace simd
} // namespace reasitic
