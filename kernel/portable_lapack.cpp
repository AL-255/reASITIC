#include "portable_lapack.hpp"
#include "opt_config.hpp"
#include "simd_math.hpp"
extern "C" {
void* malloc(__SIZE_TYPE__);
void free(void*);
}

namespace {
struct C {
    double r, i;
};

static_assert(sizeof(C) == 16, "Complex pair must be two contiguous doubles");

/// Return the magnitude of a real scalar.
inline double fabs_d(double x) {
    return x < 0.0 ? -x : x;
}

/// Sum the real and imaginary magnitudes for pivot comparisons.
inline double abs1(C z) {
    return fabs_d(z.r) + fabs_d(z.i);
}

/// Test whether both components vanish.
inline bool is_zero(C z) {
    return z.r == 0.0 && z.i == 0.0;
}

/// Reject a complex value if either component is infinite or NaN.
inline bool c_finite(C z) {
    return __builtin_isfinite(z.r) && __builtin_isfinite(z.i);
}

/// Add complex entries component by component.
inline C cadd(C a, C b) {
    return {a.r + b.r, a.i + b.i};
}

/// Subtract complex entries component by component.
inline C csub(C a, C b) {
    return {a.r - b.r, a.i - b.i};
}

/// Reverse the signs of both components.
inline C cneg(C a) {
    return {-a.r, -a.i};
}

/// Form the unconjugated complex product.
inline C cmul(C a, C b) {
    return {a.r * b.r - a.i * b.i, a.r * b.i + a.i * b.r};
}

/// Divide complex entries using the relative component magnitudes.
inline C cdiv(C a, C b) {
    if (fabs_d(b.i) >= fabs_d(b.r)) {
        const double r = b.r / b.i, d = r * r * b.i + b.i;
        return {(a.r * r + a.i) / d, (a.i * r - a.r) / d};
    }
    const double r = b.i / b.r, d = r * r * b.r + b.r;
    return {(a.i * r + a.r) / d, (a.i - a.r * r) / d};
}

/// Compute the complex reciprocal.
inline C cinv(C b) {
    return cdiv({1.0, 0.0}, b);
}

/// Exchange two complex entries in place.
inline void cswap(C& a, C& b) {
    const C t = a;
    a = b;
    b = t;
}

struct Mat {
    C* data;
    int ld;

    /// Access a column-major cell using the leading dimension.
    inline C& at(int r, int c) const {
        return data[c * ld + r];
    }

    /// Create a submatrix view that retains the parent column stride.
    inline Mat sub(int r, int c) const {
        return {data + c * ld + r, ld};
    }
};

/// Find the index of the largest complex one-norm in a strided vector.
inline int izamax(int n, const C* x, int inc) {
    if (n < 1 || inc < 1)
        return 0;
    int best = 0;
    double m = abs1(x[0]);
    for (int i = 1; i < n; ++i) {
        const double v = abs1(x[i * inc]);
        if (v > m) {
            m = v;
            best = i;
        }
    }
    return best;
}

/// Copy complex vector entries between the supplied strides.
inline void zcopy(int n, const C* x, int incx, C* y, int incy) {
    for (int i = 0; i < n; ++i)
        y[i * incy] = x[i * incx];
}

/// Exchange corresponding entries of two strided vectors.
inline void zswap(int n, C* x, int incx, C* y, int incy) {
    for (int i = 0; i < n; ++i)
        cswap(x[i * incx], y[i * incy]);
}

/// Scale a complex vector in place.
inline void zscal(int n, C alpha, C* x, int inc) {
#if REASITIC_OPT_SIMD
    if (inc == 1 && n > 0) {
        reasitic::simd::zscal_contig(n, alpha.r, alpha.i, &x[0].r);
        return;
    }
#endif
    for (int i = 0; i < n; ++i)
        x[i * inc] = cmul(alpha, x[i * inc]);
}

/// Accumulate a scaled complex vector into the destination.
inline void zaxpy(int n, C alpha, const C* x, int incx, C* y, int incy) {
    if (n <= 0 || is_zero(alpha))
        return;
#if REASITIC_OPT_SIMD
    if (incx == 1 && incy == 1) {
        reasitic::simd::zaxpy_contig(n, alpha.r, alpha.i, &x[0].r, &y[0].r);
        return;
    }
#endif
    for (int i = 0; i < n; ++i)
        y[i * incy] = cadd(y[i * incy], cmul(alpha, x[i * incx]));
}

/// Compute a complex dot product without conjugating either input.
inline C zdotu(int n, const C* x, int incx, const C* y, int incy) {
#if REASITIC_OPT_SIMD
    if (incx == 1 && incy == 1 && n > 0) {
        double sr = 0.0, si = 0.0;
        reasitic::simd::zdotu_contig(n, &x[0].r, &y[0].r, sr, si);
        return {sr, si};
    }
#endif
    double sr = 0.0, si = 0.0;
    for (int i = 0; i < n; ++i) {
        const C p = cmul(x[i * incx], y[i * incy]);
        sr += p.r;
        si += p.i;
    }
    return {sr, si};
}

/// Apply an unconjugated rank-one update to the upper triangle.
inline void zsyr_upper(int n, C alpha, const C* x, Mat a) {
    if (n <= 0 || is_zero(alpha))
        return;
    for (int j = 0; j < n; ++j) {
        const C xj = x[j];
        if (is_zero(xj))
            continue;
        const C t = cmul(alpha, xj);
        C* col = &a.at(0, j);
#if REASITIC_OPT_SIMD
        reasitic::simd::zaxpy_contig(j + 1, t.r, t.i, &x[0].r, &col[0].r);
#else
        for (int i = 0; i <= j; ++i) {
            const C xi = x[i];
            col[i].r += xi.r * t.r - xi.i * t.i;
            col[i].i += xi.r * t.i + xi.i * t.r;
        }
#endif
    }
}

/// Multiply by a complex symmetric matrix stored in its upper triangle.
inline void zsymv_upper(int n, C alpha, Mat a, const C* x, C* y) {
    for (int i = 0; i < n; ++i)
        y[i] = {0.0, 0.0};
    if (n <= 0 || is_zero(alpha))
        return;
    for (int j = 0; j < n; ++j) {
        const C t1 = cmul(alpha, x[j]);
        double t2r = 0.0, t2i = 0.0;
        const C* col = &a.at(0, j);
#if REASITIC_OPT_SIMD
        {
            using namespace reasitic::simd;
            f64x2 t1_rr, t1_ii;
            c_prep_mul(t1.r, t1.i, t1_rr, t1_ii);
            f64x2 acc = f64x2_zero();
            for (int i = 0; i < j; ++i) {
                const f64x2 aij = f64x2_load(&col[i].r);
                const f64x2 yi = f64x2_load(&y[i].r);
                f64x2_store(&y[i].r, c_fma(yi, t1_rr, t1_ii, aij));
                acc = f64x2_add(acc, c_mul(aij, f64x2_load(&x[i].r)));
            }
            t2r = f64x2_lo(acc);
            t2i = f64x2_hi(acc);
        }
#else
        for (int i = 0; i < j; ++i) {
            const C aij = col[i];
            y[i].r += t1.r * aij.r - t1.i * aij.i;
            y[i].i += t1.r * aij.i + t1.i * aij.r;
            const C xi = x[i];
            t2r += aij.r * xi.r - aij.i * xi.i;
            t2i += aij.r * xi.i + aij.i * xi.r;
        }
#endif
        const C d = cmul(t1, col[j]);
        const C q = cmul(alpha, {t2r, t2i});
        y[j].r += d.r + q.r;
        y[j].i += d.i + q.i;
    }
}

/// Apply the untransposed matrix to a vector.
inline void zgemv_n(int m, int n, C alpha, Mat a, const C* x, int incx, C* y) {
    if (m <= 0 || n <= 0 || is_zero(alpha))
        return;
#if REASITIC_OPT_SIMD
    C ts[4];
    const double* cols[4];
    int cnt = 0;
    for (int j = 0; j < n; ++j) {
        const C xj = x[j * incx];
        if (is_zero(xj))
            continue;
        ts[cnt] = cmul(alpha, xj);
        cols[cnt] = &a.at(0, j).r;
        ++cnt;
        if (cnt == 4) {
            reasitic::simd::zaxpy4_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i, cols[1],
                                          ts[2].r, ts[2].i, cols[2], ts[3].r, ts[3].i, cols[3],
                                          &y[0].r);
            cnt = 0;
        }
    }
    if (cnt >= 2) {
        reasitic::simd::zaxpy2_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i, cols[1],
                                      &y[0].r);
        if (cnt == 3)
            reasitic::simd::zaxpy_contig(m, ts[2].r, ts[2].i, cols[2], &y[0].r);
    } else if (cnt == 1) {
        reasitic::simd::zaxpy_contig(m, ts[0].r, ts[0].i, cols[0], &y[0].r);
    }
#else
    for (int j = 0; j < n; ++j) {
        const C xj = x[j * incx];
        if (is_zero(xj))
            continue;
        const C t = cmul(alpha, xj);
        const C* col = &a.at(0, j);
        for (int i = 0; i < m; ++i) {
            y[i].r += t.r * col[i].r - t.i * col[i].i;
            y[i].i += t.r * col[i].i + t.i * col[i].r;
        }
    }
#endif
}

/// Accumulate a scaled matrix product without transposing either factor.
inline void zgemm_nn(int m, int n, int k, C alpha, Mat a, Mat b, Mat out) {
    if (m <= 0 || n <= 0 || k <= 0 || is_zero(alpha))
        return;
#if REASITIC_OPT_SIMD
    for (int j = 0; j < n; ++j) {
        double* cj = &out.at(0, j).r;
        C ts[4];
        const double* cols[4];
        int cnt = 0;
        for (int l = 0; l < k; ++l) {
            const C blj = b.at(l, j);
            if (is_zero(blj))
                continue;
            ts[cnt] = cmul(alpha, blj);
            cols[cnt] = &a.at(0, l).r;
            ++cnt;
            if (cnt == 4) {
                reasitic::simd::zaxpy4_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i,
                                              cols[1], ts[2].r, ts[2].i, cols[2], ts[3].r, ts[3].i,
                                              cols[3], cj);
                cnt = 0;
            }
        }
        if (cnt >= 2) {
            reasitic::simd::zaxpy2_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i, cols[1],
                                          cj);
            if (cnt == 3)
                reasitic::simd::zaxpy_contig(m, ts[2].r, ts[2].i, cols[2], cj);
        } else if (cnt == 1) {
            reasitic::simd::zaxpy_contig(m, ts[0].r, ts[0].i, cols[0], cj);
        }
    }
#else
    for (int j = 0; j < n; ++j) {
        C* cj = &out.at(0, j);
        for (int l = 0; l < k; ++l) {
            const C blj = b.at(l, j);
            if (is_zero(blj))
                continue;
            const C t = cmul(alpha, blj);
            const C* al = &a.at(0, l);
            for (int i = 0; i < m; ++i) {
                cj[i].r += t.r * al[i].r - t.i * al[i].i;
                cj[i].i += t.r * al[i].i + t.i * al[i].r;
            }
        }
    }
#endif
}

/// Accumulate a scaled product with the second matrix transposed without conjugation.
inline void zgemm_nt(int m, int n, int k, C alpha, Mat a, Mat b, Mat out) {
    if (m <= 0 || n <= 0 || k <= 0 || is_zero(alpha))
        return;
#if REASITIC_OPT_SIMD
    for (int j = 0; j < n; ++j) {
        double* cj = &out.at(0, j).r;
        C ts[4];
        const double* cols[4];
        int cnt = 0;
        for (int l = 0; l < k; ++l) {
            const C bjl = b.at(j, l);
            if (is_zero(bjl))
                continue;
            ts[cnt] = cmul(alpha, bjl);
            cols[cnt] = &a.at(0, l).r;
            ++cnt;
            if (cnt == 4) {
                reasitic::simd::zaxpy4_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i,
                                              cols[1], ts[2].r, ts[2].i, cols[2], ts[3].r, ts[3].i,
                                              cols[3], cj);
                cnt = 0;
            }
        }
        if (cnt >= 2) {
            reasitic::simd::zaxpy2_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i, cols[1],
                                          cj);
            if (cnt == 3)
                reasitic::simd::zaxpy_contig(m, ts[2].r, ts[2].i, cols[2], cj);
        } else if (cnt == 1) {
            reasitic::simd::zaxpy_contig(m, ts[0].r, ts[0].i, cols[0], cj);
        }
    }
#else
    for (int j = 0; j < n; ++j) {
        C* cj = &out.at(0, j);
        for (int l = 0; l < k; ++l) {
            const C bjl = b.at(j, l);
            if (is_zero(bjl))
                continue;
            const C t = cmul(alpha, bjl);
            const C* al = &a.at(0, l);
            for (int i = 0; i < m; ++i) {
                cj[i].r += t.r * al[i].r - t.i * al[i].i;
                cj[i].i += t.r * al[i].i + t.i * al[i].r;
            }
        }
    }
#endif
}

/// Unblocked Bunch-Kaufman ZSYTF2 (upper)
int zsytf2_upper(int n, Mat a, int* ipiv) {
    constexpr double alpha = 0.6403882032022076; // (1 + sqrt(17)) / 8
    int info = 0;
    for (int k = n - 1; k >= 0;) {
        int kstep = 1, kp = k;
        const double absakk = abs1(a.at(k, k));
        const int imax = k > 0 ? izamax(k, &a.at(0, k), 1) : 0;
        const double colmax = k > 0 ? abs1(a.at(imax, k)) : 0.0;
        if ((absakk == 0.0 && colmax == 0.0) || !__builtin_isfinite(absakk) ||
            !__builtin_isfinite(colmax)) {
            if (info == 0)
                info = k + 1;
        } else {
            if (absakk < alpha * colmax) {
                const int jmax = imax + 1 + izamax(k - imax, &a.at(imax, imax + 1), a.ld);
                double rowmax = abs1(a.at(imax, jmax));
                if (imax > 0) {
                    const int j = izamax(imax, &a.at(0, imax), 1);
                    const double v = abs1(a.at(j, imax));
                    if (v > rowmax)
                        rowmax = v;
                }
                if (absakk < alpha * colmax * (colmax / rowmax)) {
                    kp = imax;
                    if (abs1(a.at(imax, imax)) < alpha * rowmax)
                        kstep = 2;
                }
            }
            const int kk = k - kstep + 1;
            if (kp != kk) {
                zswap(kp, &a.at(0, kk), 1, &a.at(0, kp), 1);
                zswap(kk - kp - 1, &a.at(kp + 1, kk), 1, &a.at(kp, kp + 1), a.ld);
                cswap(a.at(kk, kk), a.at(kp, kp));
                if (kstep == 2)
                    cswap(a.at(k - 1, k), a.at(kp, k));
            }
            if (kstep == 1) {
                const C r1 = cinv(a.at(k, k));
                if (!c_finite(r1)) {
                    if (info == 0)
                        info = k + 1;
                } else {
                    zsyr_upper(k, cneg(r1), &a.at(0, k), a);
                    zscal(k, r1, &a.at(0, k), 1);
                }
            } else if (k > 1) {
                const C d12 = a.at(k - 1, k);
                const C d22 = cdiv(a.at(k - 1, k - 1), d12);
                const C d11 = cdiv(a.at(k, k), d12);
                const C det = csub(cmul(d11, d22), {1.0, 0.0});
                if (is_zero(det) || !c_finite(det)) {
                    if (info == 0)
                        info = k + 1;
                } else {
                    const C t = cinv(det);
                    const C d = cdiv(t, d12);
                    if (!c_finite(d)) {
                        if (info == 0)
                            info = k + 1;
                    } else
                        for (int j = k - 2; j >= 0; --j) {
                            const C wkm1 = cmul(d, csub(cmul(d11, a.at(j, k - 1)), a.at(j, k)));
                            const C wk = cmul(d, csub(cmul(d22, a.at(j, k)), a.at(j, k - 1)));
#if REASITIC_OPT_SIMD
                            reasitic::simd::zaxpy2_contig(j + 1, -wk.r, -wk.i, &a.at(0, k).r,
                                                          -wkm1.r, -wkm1.i, &a.at(0, k - 1).r,
                                                          &a.at(0, j).r);
#else
                            for (int i = j; i >= 0; --i) {
                                const C aik = a.at(i, k), aik1 = a.at(i, k - 1);
                                a.at(i, j) =
                                    csub(a.at(i, j), cadd(cmul(aik, wk), cmul(aik1, wkm1)));
                            }
#endif
                            a.at(j, k) = wk;
                            a.at(j, k - 1) = wkm1;
                        }
                }
            }
        }
        if (kstep == 1)
            ipiv[k] = kp + 1;
        else {
            ipiv[k] = -(kp + 1);
            ipiv[k - 1] = -(kp + 1);
        }
        k -= kstep;
    }
    return info;
}

/// Blocked Bunch-Kaufman panel ZLASYF (upper)
int zlasyf_upper(int n, int nb, Mat a, int* ipiv, Mat w, int& kb) {
    constexpr double alpha = 0.6403882032022076;
    const C minus{-1.0, 0.0};
    int info = 0, k = n - 1, kw = 0;
    for (;;) {
        kw = nb + k - n;
        if (k < 0 || (nb < n && k <= n - nb))
            break;
        zcopy(k + 1, &a.at(0, k), 1, &w.at(0, kw), 1);
        if (k < n - 1)
            zgemv_n(k + 1, n - k - 1, minus, a.sub(0, k + 1), &w.at(k, kw + 1), w.ld, &w.at(0, kw));
        int kstep = 1, kp = k;
        const double absakk = abs1(w.at(k, kw));
        const int imax = k > 0 ? izamax(k, &w.at(0, kw), 1) : 0;
        const double colmax = k > 0 ? abs1(w.at(imax, kw)) : 0.0;
        if ((absakk == 0.0 && colmax == 0.0) || !__builtin_isfinite(absakk) ||
            !__builtin_isfinite(colmax)) {
            if (info == 0)
                info = k + 1;
        } else {
            if (absakk < alpha * colmax) {
                zcopy(imax + 1, &a.at(0, imax), 1, &w.at(0, kw - 1), 1);
                zcopy(k - imax, &a.at(imax, imax + 1), a.ld, &w.at(imax + 1, kw - 1), 1);
                if (k < n - 1)
                    zgemv_n(k + 1, n - k - 1, minus, a.sub(0, k + 1), &w.at(imax, kw + 1), w.ld,
                            &w.at(0, kw - 1));
                const int jmax = imax + 1 + izamax(k - imax, &w.at(imax + 1, kw - 1), 1);
                double rowmax = abs1(w.at(jmax, kw - 1));
                if (imax > 0) {
                    const int j = izamax(imax, &w.at(0, kw - 1), 1);
                    const double v = abs1(w.at(j, kw - 1));
                    if (v > rowmax)
                        rowmax = v;
                }
                if (absakk < alpha * colmax * (colmax / rowmax)) {
                    kp = imax;
                    if (abs1(w.at(imax, kw - 1)) >= alpha * rowmax)
                        zcopy(k + 1, &w.at(0, kw - 1), 1, &w.at(0, kw), 1);
                    else
                        kstep = 2;
                }
            }
            const int kk = k - kstep + 1, kkw = kw - kstep + 1;
            if (kp != kk) {
                a.at(kp, k) = a.at(kk, k);
                zcopy(k - kp - 1, &a.at(kp + 1, kk), 1, &a.at(kp, kp + 1), a.ld);
                zcopy(kp + 1, &a.at(0, kk), 1, &a.at(0, kp), 1);
                zswap(n - kk, &a.at(kk, kk), a.ld, &a.at(kp, kk), a.ld);
                zswap(n - kk, &w.at(kk, kkw), w.ld, &w.at(kp, kkw), w.ld);
            }
            if (kstep == 1) {
                zcopy(k + 1, &w.at(0, kw), 1, &a.at(0, k), 1);
                const C r1 = cinv(a.at(k, k));
                if (!c_finite(r1)) {
                    if (info == 0)
                        info = k + 1;
                } else
                    zscal(k, r1, &a.at(0, k), 1);
            } else {
                if (k > 1) {
                    const C d12 = w.at(k - 1, kw);
                    const C d11 = cdiv(w.at(k, kw), d12);
                    const C d22 = cdiv(w.at(k - 1, kw - 1), d12);
                    const C det = csub(cmul(d11, d22), {1.0, 0.0});
                    if (is_zero(det) || !c_finite(det)) {
                        if (info == 0)
                            info = k + 1;
                    } else {
                        const C t = cinv(det);
                        const C d = cdiv(t, d12);
                        if (!c_finite(d)) {
                            if (info == 0)
                                info = k + 1;
                        } else
                            for (int j = 0; j < k - 1; ++j) {
                                a.at(j, k - 1) =
                                    cmul(d, csub(cmul(d11, w.at(j, kw - 1)), w.at(j, kw)));
                                a.at(j, k) = cmul(d, csub(cmul(d22, w.at(j, kw)), w.at(j, kw - 1)));
                            }
                    }
                }
                a.at(k - 1, k - 1) = w.at(k - 1, kw - 1);
                a.at(k - 1, k) = w.at(k - 1, kw);
                a.at(k, k) = w.at(k, kw);
            }
        }
        if (kstep == 1)
            ipiv[k] = kp + 1;
        else {
            ipiv[k] = -(kp + 1);
            ipiv[k - 1] = -(kp + 1);
        }
        k -= kstep;
    }
    if (k >= 0) {
        for (int j = (k / nb) * nb; j >= 0; j -= nb) {
            const int jb = k - j + 1 < nb ? k - j + 1 : nb;
            for (int jj = j; jj < j + jb; ++jj)
                zgemv_n(jj - j + 1, n - k - 1, minus, a.sub(j, k + 1), &w.at(jj, kw + 1), w.ld,
                        &a.at(j, jj));
            zgemm_nt(j, jb, n - k - 1, minus, a.sub(0, k + 1), w.sub(j, kw + 1), a.sub(0, j));
        }
    }
    for (int j = k + 1; j < n;) {
        const int jj = j, jp = (ipiv[j] < 0 ? -ipiv[j] : ipiv[j]) - 1;
        if (ipiv[j] < 0)
            ++j;
        ++j;
        if (jp != jj && j < n)
            zswap(n - j, &a.at(jp, j), a.ld, &a.at(jj, j), a.ld);
    }
    kb = n - k - 1;
    return info;
}

/// Invert a symmetric matrix from its upper triangular factors and pivots.
int zsytri_upper(int n, Mat a, const int* ipiv, C* work) {
    for (int i = n - 1; i >= 0; --i)
        if (ipiv[i] > 0 && (is_zero(a.at(i, i)) || !c_finite(a.at(i, i))))
            return i + 1;
    const C minus{-1.0, 0.0};
    for (int k = 0; k < n;) {
        int kstep = 1;
        if (ipiv[k] > 0) {
            a.at(k, k) = cinv(a.at(k, k));
            if (!c_finite(a.at(k, k)))
                return k + 1;
            if (k > 0) {
                zcopy(k, &a.at(0, k), 1, work, 1);
                zsymv_upper(k, minus, a, work, &a.at(0, k));
                a.at(k, k) = csub(a.at(k, k), zdotu(k, work, 1, &a.at(0, k), 1));
            }
        } else {
            const C t = a.at(k, k + 1);
            if (is_zero(t) || !c_finite(t))
                return k + 1;
            const C ak = cdiv(a.at(k, k), t), akp1 = cdiv(a.at(k + 1, k + 1), t),
                    akkp1 = cdiv(a.at(k, k + 1), t);
            const C d = cmul(t, csub(cmul(ak, akp1), {1.0, 0.0}));
            if (is_zero(d) || !c_finite(d))
                return k + 1;
            a.at(k, k) = cdiv(akp1, d);
            a.at(k + 1, k + 1) = cdiv(ak, d);
            a.at(k, k + 1) = cdiv(cneg(akkp1), d);
            if (!c_finite(a.at(k, k)) || !c_finite(a.at(k + 1, k + 1)) || !c_finite(a.at(k, k + 1)))
                return k + 1;
            if (k > 0) {
                zcopy(k, &a.at(0, k), 1, work, 1);
                zsymv_upper(k, minus, a, work, &a.at(0, k));
                a.at(k, k) = csub(a.at(k, k), zdotu(k, work, 1, &a.at(0, k), 1));
                a.at(k, k + 1) = csub(a.at(k, k + 1), zdotu(k, &a.at(0, k), 1, &a.at(0, k + 1), 1));
                zcopy(k, &a.at(0, k + 1), 1, work, 1);
                zsymv_upper(k, minus, a, work, &a.at(0, k + 1));
                a.at(k + 1, k + 1) =
                    csub(a.at(k + 1, k + 1), zdotu(k, work, 1, &a.at(0, k + 1), 1));
            }
            kstep = 2;
        }
        const int kp = (ipiv[k] < 0 ? -ipiv[k] : ipiv[k]) - 1;
        if (kp != k) {
            zswap(kp, &a.at(0, k), 1, &a.at(0, kp), 1);
            zswap(k - kp - 1, &a.at(kp + 1, k), 1, &a.at(kp, kp + 1), a.ld);
            cswap(a.at(k, k), a.at(kp, kp));
            if (kstep == 2)
                cswap(a.at(k, k + 1), a.at(kp, k + 1));
        }
        k += kstep;
    }
    return 0;
}

// General LU ZGETRF + ZGETRI

/// Accumulate an unconjugated outer product into a general matrix.
inline void zgeru(int m, int n, C alpha, const C* x, const C* y, int incy, Mat a) {
    if (m <= 0 || n <= 0 || is_zero(alpha))
        return;
    for (int j = 0; j < n; ++j) {
        const C yj = y[j * incy];
        if (is_zero(yj))
            continue;
        const C t = cmul(alpha, yj);
        C* col = &a.at(0, j);
#if REASITIC_OPT_SIMD
        reasitic::simd::zaxpy_contig(m, t.r, t.i, &x[0].r, &col[0].r);
#else
        for (int i = 0; i < m; ++i) {
            col[i].r += x[i].r * t.r - x[i].i * t.i;
            col[i].i += x[i].r * t.i + x[i].i * t.r;
        }
#endif
    }
}

/// Solve a unit lower triangular system in place by forward substitution.
inline void ztrsm_left_lower_unit(int m, int n, Mat a, Mat b) {
    for (int j = 0; j < n; ++j) {
        C* bj = &b.at(0, j);
        for (int k = 0; k < m; ++k) {
            const C bkj = bj[k];
            if (is_zero(bkj))
                continue;
            const C* ak = &a.at(0, k);
#if REASITIC_OPT_SIMD
            if (k + 1 < m)
                reasitic::simd::zaxpy_contig(m - k - 1, -bkj.r, -bkj.i, &ak[k + 1].r, &bj[k + 1].r);
#else
            for (int i = k + 1; i < m; ++i) {
                bj[i].r -= bkj.r * ak[i].r - bkj.i * ak[i].i;
                bj[i].i -= bkj.r * ak[i].i + bkj.i * ak[i].r;
            }
#endif
        }
    }
}

/// Solve a right-sided triangular system with optional unit diagonal.
inline void ztrsm_right(int m, int n, C alpha, Mat a, bool upper, bool unit, Mat b) {
    if (alpha.r != 1.0 || alpha.i != 0.0) {
        for (int j = 0; j < n; ++j) {
            C* bj = &b.at(0, j);
#if REASITIC_OPT_SIMD
            reasitic::simd::zscal_contig(m, alpha.r, alpha.i, &bj[0].r);
#else
            for (int i = 0; i < m; ++i)
                bj[i] = cmul(alpha, bj[i]);
#endif
        }
    }
    for (int jj = 0; jj < n; ++jj) {
        const int j = upper ? jj : n - 1 - jj;
        const int start = upper ? 0 : j + 1, end = upper ? j : n;
        C* bj = &b.at(0, j);
#if REASITIC_OPT_SIMD
        C ts[4];
        const double* cols[4];
        int cnt = 0;
        for (int k = start; k < end; ++k) {
            const C akj = a.at(k, j);
            if (is_zero(akj))
                continue;
            ts[cnt] = {-akj.r, -akj.i};
            cols[cnt] = &b.at(0, k).r;
            ++cnt;
            if (cnt == 4) {
                reasitic::simd::zaxpy4_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i,
                                              cols[1], ts[2].r, ts[2].i, cols[2], ts[3].r, ts[3].i,
                                              cols[3], &bj[0].r);
                cnt = 0;
            }
        }
        if (cnt >= 2) {
            reasitic::simd::zaxpy2_contig(m, ts[0].r, ts[0].i, cols[0], ts[1].r, ts[1].i, cols[1],
                                          &bj[0].r);
            if (cnt == 3)
                reasitic::simd::zaxpy_contig(m, ts[2].r, ts[2].i, cols[2], &bj[0].r);
        } else if (cnt == 1) {
            reasitic::simd::zaxpy_contig(m, ts[0].r, ts[0].i, cols[0], &bj[0].r);
        }
        if (!unit) {
            const C inv = cinv(a.at(j, j));
            reasitic::simd::zscal_contig(m, inv.r, inv.i, &bj[0].r);
        }
#else
        for (int k = start; k < end; ++k) {
            const C akj = a.at(k, j);
            if (is_zero(akj))
                continue;
            const C* bk = &b.at(0, k);
            for (int i = 0; i < m; ++i) {
                bj[i].r -= akj.r * bk[i].r - akj.i * bk[i].i;
                bj[i].i -= akj.r * bk[i].i + akj.i * bk[i].r;
            }
        }
        if (!unit) {
            const C inv = cinv(a.at(j, j));
            for (int i = 0; i < m; ++i)
                bj[i] = cmul(inv, bj[i]);
        }
#endif
    }
}

/// Multiply the right-hand sides on the left by an upper triangular matrix.
inline void ztrmm_left_upper(int m, int n, Mat a, Mat b) {
    for (int j = 0; j < n; ++j) {
        C* bj = &b.at(0, j);
        for (int k = 0; k < m; ++k) {
            const C bkj = bj[k];
            if (is_zero(bkj))
                continue;
            const C* ak = &a.at(0, k);
#if REASITIC_OPT_SIMD
            if (k > 0)
                reasitic::simd::zaxpy_contig(k, bkj.r, bkj.i, &ak[0].r, &bj[0].r);
#else
            for (int i = 0; i < k; ++i) {
                bj[i].r += bkj.r * ak[i].r - bkj.i * ak[i].i;
                bj[i].i += bkj.r * ak[i].i + bkj.i * ak[i].r;
            }
#endif
            bj[k] = cmul(bkj, ak[k]);
        }
    }
}

/// Compute an unblocked LU factorization with row pivoting.
int zgetf2(int m, int n, Mat a, int* ipiv) {
    const int steps = m < n ? m : n;
    int info = 0;
    const C minus{-1.0, 0.0};
    for (int j = 0; j < steps; ++j) {
        const int jp = j + izamax(m - j, &a.at(j, j), 1);
        ipiv[j] = jp + 1;
        if (!is_zero(a.at(jp, j)) && c_finite(a.at(jp, j))) {
            if (jp != j)
                zswap(n, &a.at(j, 0), a.ld, &a.at(jp, 0), a.ld);
            if (j < m - 1) {
                const C inv = cinv(a.at(j, j));
                if (!c_finite(inv)) {
                    if (info == 0)
                        info = j + 1;
                } else
                    zscal(m - j - 1, inv, &a.at(j + 1, j), 1);
            }
        } else if (info == 0)
            info = j + 1;
        if (j < steps - 1)
            zgeru(m - j - 1, n - j - 1, minus, &a.at(j + 1, j), &a.at(j, j + 1), a.ld,
                  a.sub(j + 1, j + 1));
    }
    return info;
}

/// Factor a general matrix in panels and update the trailing blocks.
int zgetrf(int n, Mat a, int* ipiv) {
    constexpr int nb = 64;
    if (n <= nb)
        return zgetf2(n, n, a, ipiv);
    const C minus{-1.0, 0.0};
    int info = 0;
    for (int j = 0; j < n; j += nb) {
        const int jb = n - j < nb ? n - j : nb;
        const int part = zgetf2(n - j, jb, a.sub(j, j), ipiv + j);
        if (info == 0 && part > 0)
            info = part + j;
        for (int k = j; k < j + jb; ++k)
            ipiv[k] += j;
        for (int k = j; k < j + jb; ++k)
            if (ipiv[k] != k + 1)
                zswap(j, &a.at(k, 0), a.ld, &a.at(ipiv[k] - 1, 0), a.ld);
        if (j + jb < n) {
            for (int k = j; k < j + jb; ++k)
                if (ipiv[k] != k + 1)
                    zswap(n - j - jb, &a.at(k, j + jb), a.ld, &a.at(ipiv[k] - 1, j + jb), a.ld);
            ztrsm_left_lower_unit(jb, n - j - jb, a.sub(j, j), a.sub(j, j + jb));
            zgemm_nn(n - j - jb, n - j - jb, jb, minus, a.sub(j + jb, j), a.sub(j, j + jb),
                     a.sub(j + jb, j + jb));
        }
    }
    return info;
}

/// Invert an upper triangular matrix one column at a time.
int ztrti2_upper(int n, Mat a) {
    for (int j = 0; j < n; ++j) {
        if (is_zero(a.at(j, j)) || !c_finite(a.at(j, j)))
            return j + 1;
        const C v = cinv(a.at(j, j));
        if (!c_finite(v))
            return j + 1;
        a.at(j, j) = v;
        C* aj = &a.at(0, j);
        for (int k = 0; k < j; ++k) {
            const C ajk = aj[k];
            if (is_zero(ajk))
                continue;
            const C* ak = &a.at(0, k);
#if REASITIC_OPT_SIMD
            if (k > 0)
                reasitic::simd::zaxpy_contig(k, ajk.r, ajk.i, &ak[0].r, &aj[0].r);
#else
            for (int i = 0; i < k; ++i) {
                aj[i].r += ajk.r * ak[i].r - ajk.i * ak[i].i;
                aj[i].i += ajk.r * ak[i].i + ajk.i * ak[i].r;
            }
#endif
            aj[k] = cmul(ajk, ak[k]);
        }
        zscal(j, cneg(v), aj, 1);
    }
    return 0;
}

/// Invert an upper triangular matrix in blocks.
int ztrtri_upper(int n, Mat a) {
    for (int j = 0; j < n; ++j)
        if (is_zero(a.at(j, j)) || !c_finite(a.at(j, j)))
            return j + 1;
    constexpr int nb = 64;
    if (n <= nb)
        return ztrti2_upper(n, a);
    const C minus{-1.0, 0.0};
    for (int j = 0; j < n; j += nb) {
        const int jb = n - j < nb ? n - j : nb;
        ztrmm_left_upper(j, jb, a, a.sub(0, j));
        ztrsm_right(j, jb, minus, a.sub(j, j), true, false, a.sub(0, j));
        const int info = ztrti2_upper(jb, a.sub(j, j));
        if (info)
            return j + info;
    }
    return 0;
}
} // namespace

namespace reasitic {
/// Invert the complex symmetric upper triangle in place and optionally mirror it.
bool portable_invert_symmetric(int n, double* matrix, bool mirror) {
    if (n == 0)
        return true;
    if (n < 0 || !matrix)
        return false;
    const int nb = n > 64 ? 64 : 1;
    const __SIZE_TYPE__ count = static_cast<__SIZE_TYPE__>(n) * static_cast<__SIZE_TYPE__>(n);
    auto* ipiv = static_cast<int*>(malloc(static_cast<__SIZE_TYPE__>(n) * sizeof(int)));
    auto* work = static_cast<C*>(
        malloc(static_cast<__SIZE_TYPE__>(n) * static_cast<__SIZE_TYPE__>(nb) * sizeof(C)));
    auto* copy = static_cast<C*>(malloc(count * sizeof(C)));
    if (!ipiv || !work || !copy) {
        free(copy);
        free(work);
        free(ipiv);
        return false;
    }
    const auto* src = reinterpret_cast<const C*>(matrix);
    for (__SIZE_TYPE__ i = 0; i < count; ++i)
        copy[i] = src[i];
    const Mat a{copy, n};
    int info = 0;
    for (int k = n; k > 0;) {
        int kb = k, partial;
        if (nb > 1 && k > nb)
            partial = zlasyf_upper(k, nb, a, ipiv, {work, n}, kb);
        else {
            partial = zsytf2_upper(k, a, ipiv);
            kb = k;
        }
        if (info == 0 && partial > 0)
            info = partial;
        k -= kb;
    }
    bool ok = false;
    if (info == 0 && zsytri_upper(n, a, ipiv, work) == 0) {
        ok = true;
        for (int j = 0; j < n && ok; ++j)
            for (int i = 0; i <= j; ++i)
                if (!c_finite(a.at(i, j))) {
                    ok = false;
                    break;
                }
        if (ok && mirror)
            for (int j = 0; j < n; ++j)
                for (int i = 0; i < j; ++i)
                    a.at(j, i) = a.at(i, j);
    }
    if (ok) {
        auto* dst = reinterpret_cast<C*>(matrix);
        for (__SIZE_TYPE__ i = 0; i < count; ++i)
            dst[i] = copy[i];
    }
    free(copy);
    free(work);
    free(ipiv);
    return ok;
}

/// Invert a general complex matrix in place using pivoted LU.
bool portable_invert_general(int n, double* matrix) {
    if (n == 0)
        return true;
    if (n < 0 || !matrix)
        return false;
    const int nb = n > 64 ? 64 : 1;
    const __SIZE_TYPE__ count = static_cast<__SIZE_TYPE__>(n) * static_cast<__SIZE_TYPE__>(n);
    auto* ipiv = static_cast<int*>(malloc(static_cast<__SIZE_TYPE__>(n) * sizeof(int)));
    auto* work = static_cast<C*>(
        malloc(static_cast<__SIZE_TYPE__>(n) * static_cast<__SIZE_TYPE__>(nb) * sizeof(C)));
    auto* copy = static_cast<C*>(malloc(count * sizeof(C)));
    if (!ipiv || !work || !copy) {
        free(copy);
        free(work);
        free(ipiv);
        return false;
    }
    const auto* src = reinterpret_cast<const C*>(matrix);
    for (__SIZE_TYPE__ i = 0; i < count; ++i)
        copy[i] = src[i];
    const Mat a{copy, n};
    bool ok = false;
    if (zgetrf(n, a, ipiv) == 0 && ztrtri_upper(n, a) == 0) {
        const C one{1.0, 0.0}, minus{-1.0, 0.0};
        if (nb < 2 || nb >= n) {
            for (int j = n - 1; j >= 0; --j) {
                for (int i = j + 1; i < n; ++i) {
                    work[i] = a.at(i, j);
                    a.at(i, j) = {0.0, 0.0};
                }
                if (j < n - 1)
                    zgemv_n(n, n - j - 1, minus, a.sub(0, j + 1), work + j + 1, 1, &a.at(0, j));
            }
        } else {
            for (int j = ((n - 1) / nb) * nb; j >= 0; j -= nb) {
                const int jb = n - j < nb ? n - j : nb;
                for (int jj = j; jj < j + jb; ++jj)
                    for (int i = jj + 1; i < n; ++i) {
                        work[i + (jj - j) * n] = a.at(i, jj);
                        a.at(i, jj) = {0.0, 0.0};
                    }
                if (j + jb < n)
                    zgemm_nn(n, jb, n - j - jb, minus, a.sub(0, j + jb), {work + j + jb, n},
                             a.sub(0, j));
                ztrsm_right(n, jb, one, {work + j, n}, false, true, a.sub(0, j));
            }
        }
        for (int j = n - 2; j >= 0; --j)
            if (ipiv[j] != j + 1)
                zswap(n, &a.at(0, j), 1, &a.at(0, ipiv[j] - 1), 1);
        ok = true;
        for (int j = 0; j < n && ok; ++j)
            for (int i = 0; i < n; ++i)
                if (!c_finite(a.at(i, j))) {
                    ok = false;
                    break;
                }
    }
    if (ok) {
        auto* dst = reinterpret_cast<C*>(matrix);
        for (__SIZE_TYPE__ i = 0; i < count; ++i)
            dst[i] = copy[i];
    }
    free(copy);
    free(work);
    free(ipiv);
    return ok;
}
} // namespace reasitic
