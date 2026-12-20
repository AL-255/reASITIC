#include "portable_potential.hpp"
#include "engine.hpp"
#include "numerical_policy.hpp"
#include "opt_config.hpp"
#include "simd_math.hpp"
extern "C" double tanh(double);
extern "C" double sin(double);
extern "C" double cos(double);
extern "C" double exp(double);
extern "C" double sqrt(double);

namespace reasitic::portable_green {
using namespace asitic;
static_assert(sizeof(ComplexValue) == 16, "ComplexValue must be two contiguous doubles");

/// Preserve the existing binary64 precision of a portable kernel intermediate.
inline double binary64(double x) {
    return x;
}

/// Compute the magnitude of a real coefficient.
inline double abs_double(double x) {
    return x < 0 ? -x : x;
}

/// Multiply two complex spectral coefficients.
inline ComplexValue c_mul(ComplexValue a, ComplexValue b) {
    return {a.real * b.real - a.imag * b.imag, a.real * b.imag + a.imag * b.real};
}

/// Scale a complex quotient by the dominant denominator component.
inline ComplexValue divide(ComplexValue a, ComplexValue b) {
    if (b.imag == 0)
        return {a.real / b.real, a.imag / b.real};
    if (abs_double(b.imag) >= abs_double(b.real)) {
        const double r = b.real / b.imag, d = r * r * b.imag + b.imag;
        return {(a.real * r + a.imag) / d, (a.imag * r - a.real) / d};
    }
    const double r = b.imag / b.real, d = r * r * b.real + b.real;
    return {(a.imag * r + a.real) / d, (a.imag - a.real * r) / d};
}

/// Propagate the input admittance through one dielectric layer.
inline ComplexValue tl_step(ComplexValue y_in, ComplexValue y_lay, double th) {
    return c_mul(y_lay, divide({y_in.real + y_lay.real * th, y_in.imag + y_lay.imag * th},
                               {y_lay.real + y_in.real * th, y_lay.imag + y_in.imag * th}));
}

/// Compute the admittance looking down from the specified depth.
inline ComplexValue y_down_at(double z_pos, double k, const PotentialLayers& layers, int last) {
    const auto* z = layers.depths;
    const auto* c = layers.coefficients;
    ComplexValue yd{0, 0};
    bool has_y = false;
    for (int i = 0; i <= last; ++i) {
        const double z_hi = z_pos > z[i + 1] ? z_pos : z[i + 1], d = z[i] - z_hi;
        if (d > 0.0) {
            const ComplexValue yi = divide({1, 0}, c[i]);
            const double th = ::tanh(k * d);
            yd = has_y ? tl_step(yd, yi, th) : divide(yi, {th, 0});
            has_y = true;
        }
    }
    return yd;
}

/// Compute the admittance looking up from the specified depth.
inline ComplexValue y_up_at(double z_pos, double k, const PotentialLayers& layers, int last) {
    const auto* z = layers.depths;
    const auto* c = layers.coefficients;
    double eps_top = 0.0;
    const auto ev = reasitic::engine_view();
    if (ev.substrate && last >= 0 && last < ev.substrate_count)
        __builtin_memcpy(&eps_top, ev.substrate[last].prefix + 4, 8);
    const ComplexValue y_top = divide({1, 0}, c[last]);
    ComplexValue yu =
        eps_top > 0.0 ? ComplexValue{0.0, y_top.imag / eps_top} : ComplexValue{0.0, 0.0};
    for (int i = last; i >= 0; --i) {
        const double z_lo = z_pos < z[i] ? z_pos : z[i], d = z_lo - z[i + 1];
        if (d > 0.0)
            yu = tl_step(yu, divide({1, 0}, c[i]), ::tanh(k * d));
    }
    return yu;
}

/// Find the layer containing the midpoint of a vertical interval.
inline int layer_of_mid(double z_top, double z_bot, const double* z, int last) {
    const double zm = 0.5 * (z_top + z_bot);
    for (int i = 0; i <= last; ++i)
        if (zm >= z[i + 1] && zm <= z[i])
            return i;
    return last;
}

/// Compute complex magnitude using the larger component as a scale.
inline double c_mag(ComplexValue v) {
    const double ar = abs_double(v.real), ai = abs_double(v.imag);
    if (ar == 0.0 && ai == 0.0)
        return 0.0;
    if (ar >= ai) {
        const double r = ai / ar;
        return ar * ::sqrt(1.0 + r * r);
    }
    const double r = ar / ai;
    return ai * ::sqrt(1.0 + r * r);
}

/// Evaluate the hyperbolic secant without overflowing at large arguments.
inline double sech_safe(double x) {
    if (x >= 700.0)
        return 0.0;
    const double e = ::exp(-x);
    return (2.0 * e) / (1.0 + e * e);
}

/// Compute slab transmission and weighting factors for the terminating admittance.
inline void slab_t_alpha(double x, ComplexValue ym, ComplexValue y_end, ComplexValue& t_out,
                         ComplexValue& a_out) {
    const double th = ::tanh(x), sc = sech_safe(x);
    t_out = divide({ym.real * sc, ym.imag * sc},
                   {ym.real + y_end.real * th, ym.imag + y_end.imag * th});
    const double h = 0.5 * x;
    const double t_over_h =
        h < 1e-4 ? (1.0 - h * h / 3.0 + 2.0 * h * h * h * h / 15.0) : (::tanh(h) / h);
    const double tau = h < 1e-4 ? (h * t_over_h) : ::tanh(h);
    const double t2 = 1.0 + tau * tau;
    a_out =
        divide({t_over_h * (ym.real + y_end.real * tau), t_over_h * (ym.imag + y_end.imag * tau)},
               {ym.real * t2 + 2.0 * y_end.real * tau, ym.imag * t2 + 2.0 * y_end.imag * tau});
}

/// Evaluate the slab self-interaction term for a finite-thickness conductor.
inline ComplexValue g_ii_slab(double x, double k, ComplexValue ym, ComplexValue yd,
                              ComplexValue yu) {
    const double h = 0.5 * x;
    const double t_over_h =
        h < 1e-4 ? (1.0 - h * h / 3.0 + 2.0 * h * h * h * h / 15.0) : (::tanh(h) / h);
    const double tau = h < 1e-4 ? (h * t_over_h) : ::tanh(h);
    const double c1 =
        h < 1e-4 ? (0.5 * (h / 3.0 - 2.0 * h * h * h / 15.0)) : ((h - tau) / (2.0 * h * h));
    const ComplexValue ydyu = c_mul(yd, yu), ym2 = c_mul(ym, ym),
                       ysum{yd.real + yu.real, yd.imag + yu.imag};
    const ComplexValue ymys = c_mul(ym, ysum);
    const ComplexValue N{2.0 * ydyu.real * tau + ymys.real, 2.0 * ydyu.imag * tau + ymys.imag};
    const double t2 = 1.0 + tau * tau;
    const ComplexValue D{2.0 * (ydyu.real + ym2.real) * tau + t2 * ymys.real,
                         2.0 * (ydyu.imag + ym2.imag) * tau + t2 * ymys.imag};
    const ComplexValue r2 =
        c_mul(ym, {2.0 * ym.real + tau * ysum.real, 2.0 * ym.imag + tau * ysum.imag});
    const ComplexValue num{c1 * N.real + 0.5 * t_over_h * r2.real,
                           c1 * N.imag + 0.5 * t_over_h * r2.imag};
    const ComplexValue den = c_mul(ym, D);
    return divide(num, {k * den.real, k * den.imag});
}

/// Project the layered Green function onto the two metal slabs.
/// Exact Galerkin projection of the N-layer Maxwell electrostatic Green's function
/// (with semi-infinite open-air top boundary) onto the real-weighted equipotential
/// conducting-slab charge distribution f_a(z) = wb*delta(z_b) + wt*delta(z_t) + (wi/t)*1_[z_t,z_b].
/// Reduces identically to 1/(k*(Y_down+Y_up+y_m*k*t)) on lossless dielectrics (zero volume-charge
/// drop), and is strictly symmetric, overflow-free, and unconditionally passive (Re G > 0, -Im G > 0)
/// for every (source, target) layer pair including cross-layer lossy silicon/oxide stacks.
inline ComplexValue physics_green_3d(int source, int target, const MetalLayer* metals,
                                     const PotentialLayers& layers, int layer_count, double k) {
    const auto& sm = metals[source];
    const auto& tm = metals[target];
    const double sb = *reinterpret_cast<const double*>(sm.prefix + 0xa8),
                 tb = *reinterpret_cast<const double*>(tm.prefix + 0xa8);
    const double st = sb - sm.thickness > 0.0 ? sb - sm.thickness : 0.0,
                 t_top = tb - tm.thickness > 0.0 ? tb - tm.thickness : 0.0;
    const int last = layer_count - 1;
    const auto* z = layers.depths;
    const auto* c = layers.coefficients;
    /// Determine the surface and volume charge weights for one conductor slab.
    auto slab_weights = [&](double zt, double zb, ComplexValue& ym, ComplexValue& yd,
                            ComplexValue& yu, double& wb, double& wt, double& wi) {
        ym = divide({1, 0}, c[layer_of_mid(zt, zb, z, last)]);
        yd = y_down_at(zb, k, layers, last);
        yu = y_up_at(zt, k, layers, last);
        const double Wb = c_mag(yd), Wt = c_mag(yu), Wi = c_mag(ym) * k * (zb - zt),
                     Wtot = Wb + Wt + Wi;
        if (Wtot > 0.0) {
            wb = Wb / Wtot;
            wt = Wt / Wtot;
            wi = Wi / Wtot;
        } else {
            wb = 1.0;
            wt = 0.0;
            wi = 0.0;
        }
    };
    if (source == target || (sb == tb && st == t_top)) {
        const double t = sb - st;
        if (t <= 0.0) {
            const ComplexValue yd = y_down_at(sb, k, layers, last),
                               yu = y_up_at(sb, k, layers, last);
            return divide({1.0 / k, 0}, {yd.real + yu.real, yd.imag + yu.imag});
        }
        ComplexValue ym, yd, yu, t_up, a_up, t_dn, a_dn;
        double wb, wt, wi;
        slab_weights(st, sb, ym, yd, yu, wb, wt, wi);
        const double x = k * t, th = ::tanh(x);
        const ComplexValue yu_b = tl_step(yu, ym, th), yd_t = tl_step(yd, ym, th);
        const ComplexValue g_bb = divide({1.0 / k, 0}, {yd.real + yu_b.real, yd.imag + yu_b.imag});
        const ComplexValue g_tt = divide({1.0 / k, 0}, {yu.real + yd_t.real, yu.imag + yd_t.imag});
        slab_t_alpha(x, ym, yu, t_up, a_up);
        slab_t_alpha(x, ym, yd, t_dn, a_dn);
        const ComplexValue g_bt = c_mul(t_up, g_bb), g_bi = c_mul(a_up, g_bb),
                           g_ti = c_mul(a_dn, g_tt);
        const ComplexValue g_ii = g_ii_slab(x, k, ym, yd, yu);
        return {wb * wb * g_bb.real + wt * wt * g_tt.real + wi * wi * g_ii.real +
                    2.0 * (wb * wt * g_bt.real + wb * wi * g_bi.real + wt * wi * g_ti.real),
                wb * wb * g_bb.imag + wt * wt * g_tt.imag + wi * wi * g_ii.imag +
                    2.0 * (wb * wt * g_bt.imag + wb * wi * g_bi.imag + wt * wi * g_ti.imag)};
    }
    const bool a_hi = (sb < tb) || (sb == tb && st < t_top);
    const double zhi_b = a_hi ? sb : tb, zhi_t = a_hi ? st : t_top, thi = zhi_b - zhi_t;
    const double zlo_b = a_hi ? tb : sb, zlo_t = a_hi ? t_top : st, tlo = zlo_b - zlo_t;
    ComplexValue ym_h, yd_h, yu_h, ym_l, yd_l, yu_l;
    double wbh, wth, wih, wbl, wtl, wil;
    slab_weights(zhi_t, zhi_b, ym_h, yd_h, yu_h, wbh, wth, wih);
    slab_weights(zlo_t, zlo_b, ym_l, yd_l, yu_l, wbl, wtl, wil);
    ComplexValue th_s{1.0, 0.0}, ah_s{1.0, 0.0}, tl_s{1.0, 0.0}, al_s{1.0, 0.0};
    if (thi > 0.0)
        slab_t_alpha(k * thi, ym_h, yu_h, th_s, ah_s);
    if (tlo > 0.0)
        slab_t_alpha(k * tlo, ym_l, yd_l, tl_s, al_s);
    const ComplexValue F_h{wbh + wth * th_s.real + wih * ah_s.real,
                           wth * th_s.imag + wih * ah_s.imag};
    const ComplexValue F_l{wtl + wbl * tl_s.real + wil * al_s.real,
                           wbl * tl_s.imag + wil * al_s.imag};
    const double z_lo_face = zlo_t > zhi_b ? zlo_t : zhi_b;
    ComplexValue yin = y_down_at(z_lo_face, k, layers, last), T{1.0, 0.0};
    for (int i = 0; i <= last; ++i) {
        const double bot_i = z_lo_face < z[i] ? z_lo_face : z[i],
                     top_i = zhi_b > z[i + 1] ? zhi_b : z[i + 1], d = bot_i - top_i;
        if (d > 0.0) {
            const ComplexValue ym = divide({1, 0}, c[i]);
            const double x = k * d, th = ::tanh(x), sc = sech_safe(x);
            T = c_mul(T, divide({ym.real * sc, ym.imag * sc},
                                {ym.real + yin.real * th, ym.imag + yin.imag * th}));
            yin = tl_step(yin, ym, th);
        }
    }
    const ComplexValue ya = y_up_at(zhi_b, k, layers, last);
    const ComplexValue g_face = divide(T, {k * (ya.real + yin.real), k * (ya.imag + yin.imag)});
    return c_mul(c_mul(F_h, F_l), g_face);
}

/// Approximate the order-zero Bessel function for the radial Ewald integral.
inline double j0_ewald(double x) {
    const double ax = abs_double(x);
    if (ax < 8.0) {
        const double y = x * x;
        return (57568490574.0 +
                y * (-13362590354.0 +
                     y * (651619640.7 +
                          y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))))) /
               (57568490411.0 +
                y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y)))));
    }
    const double z = 8.0 / ax, y = z * z, xx = ax - 0.785398164;
    const double p =
        1.0 + y * (-0.1098628627e-2 +
                   y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
    const double q =
        -0.1562499995e-1 +
        y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934945152e-7)));
    return ::sqrt(0.636619772 / ax) * (::cos(xx) * p - z * ::sin(xx) * q);
}

static constexpr double cheb8_x[8] = {
    0.98078528040323043,  0.83146961230254524,  0.55557023301960229,  0.19509032201612833,
    -0.19509032201612819, -0.55557023301960196, -0.83146961230254535, -0.98078528040323043};
static constexpr double cheb8_w[8][8] = {
    {0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125},
    {0.24519632010080761, 0.20786740307563631, 0.13889255825490057, 0.048772580504032083,
     -0.048772580504032048, -0.13889255825490049, -0.20786740307563634, -0.24519632010080761},
    {0.23096988312782168, 0.095670858091272459, -0.095670858091272432, -0.23096988312782168,
     -0.23096988312782171, -0.095670858091272584, 0.095670858091272501, 0.23096988312782163},
    {0.20786740307563631, -0.048772580504032048, -0.24519632010080761, -0.13889255825490054,
     0.13889255825490046, 0.24519632010080761, 0.048772580504032194, -0.20786740307563628},
    {0.17677669529663689, -0.17677669529663687, -0.17677669529663692, 0.17677669529663684,
     0.17677669529663692, -0.17677669529663667, -0.17677669529663678, 0.17677669529663664},
    {0.13889255825490057, -0.24519632010080761, 0.048772580504032076, 0.20786740307563636,
     -0.20786740307563628, -0.048772580504032007, 0.24519632010080766, -0.13889255825490038},
    {0.095670858091272459, -0.23096988312782171, 0.23096988312782163, -0.095670858091272473,
     -0.09567085809127264, 0.23096988312782168, -0.2309698831278216, 0.09567085809127239},
    {0.048772580504032083, -0.13889255825490054, 0.20786740307563636, -0.24519632010080766,
     0.24519632010080761, -0.20786740307563625, 0.13889255825490038, -0.048772580504032145},
};

/// Evaluate hyperbolic cosine with the legacy large-argument cutoff.
double portable_potential_clipped_cosh(double x) {
    if (x > 500.)
        return 1e15;
    const double exponential = ::exp(x);
    return binary64(0.5 * (1. / exponential + exponential));
}

/// Precompute the sine and cosine factors for a transform of length n.
void portable_build_fft_twiddles(int n, double* tw_r, double* tw_i) {
    constexpr double two_pi = 0x1.921fb54442d1cp+2;
    for (int half = 1; half < n; half <<= 1) {
        const int step = half * 2;
        const double angle = two_pi / step;
        const double sine = ::sin(0.5 * angle);
        const double wpr = (sine * -2.0) * sine;
        const double wpi = ::sin(angle);
        double wr = 1.0, wi = 0.0;
        for (int m = 0; m < half; ++m) {
            tw_r[half + m] = wr;
            tw_i[half + m] = wi;
            const double old_wr = wr;
            wr = (wr * wpr - wi * wpi) + wr;
            wi = wi * wpr + old_wr * wpi + wi;
        }
    }
}

/// Run the in-place transform using precomputed twiddle factors.
void portable_potential_fft_twiddled(ComplexValue* a, int n, const double* tw_r,
                                     const double* tw_i) {
    for (int i = 0, j = 0; i < n - 1; ++i) {
        if (i < j) {
            const ComplexValue t = a[j];
            a[j] = a[i];
            a[i] = t;
        }
        int k = n >> 1;
        for (; k > 1 && j >= k; k >>= 1)
            j -= k;
        j += k;
    }
    for (int half = 1; half < n; half <<= 1) {
        const int step = half * 2;
        const double* tr_base = tw_r + half;
        const double* ti_base = tw_i + half;
#if REASITIC_OPT_SIMD
        for (int m = 0; m < half; ++m) {
            reasitic::simd::f64x2 w_rr, w_ii;
            reasitic::simd::c_prep_mul(tr_base[m], ti_base[m], w_rr, w_ii);
            for (int i = m; i < n; i += step) {
                const auto va = reasitic::simd::f64x2_load(&a[i].real);
                const auto vb = reasitic::simd::f64x2_load(&a[i + half].real);
                const auto vt = reasitic::simd::c_mul_prepped(w_rr, w_ii, vb);
                reasitic::simd::f64x2_store(&a[i + half].real, reasitic::simd::f64x2_sub(va, vt));
                reasitic::simd::f64x2_store(&a[i].real, reasitic::simd::f64x2_add(va, vt));
            }
        }
#else
        for (int m = 0; m < half; ++m) {
            const double wr = tr_base[m], wi = ti_base[m];
            for (int i = m; i < n; i += step) {
                const auto other = a[i + half];
                const double tr = wr * other.real - wi * other.imag;
                const double ti = wr * other.imag + wi * other.real;
                const double ar = a[i].real, ai = a[i].imag;
                a[i + half] = {ar - tr, ai - ti};
                a[i] = {ar + tr, ai + ti};
            }
        }
#endif
    }
}

/// Transform a vector using cached factors for the requested length.
void portable_potential_fft(ComplexValue* a, int n) {
    if (n <= 1)
        return;
    static double cached_r[2048], cached_i[2048];
    static int cached_n = 0;
    if (n <= 2048) {
        if (cached_n != n) {
            portable_build_fft_twiddles(n, cached_r, cached_i);
            cached_n = n;
        }
        portable_potential_fft_twiddled(a, n, cached_r, cached_i);
        return;
    }
    for (int i = 0, j = 0; i < n - 1; ++i) {
        if (i < j) {
            const ComplexValue t = a[j];
            a[j] = a[i];
            a[i] = t;
        }
        int k = n >> 1;
        for (; k > 1 && j >= k; k >>= 1)
            j -= k;
        j += k;
    }
    for (int half = 1; half < n;) {
        const int step = half * 2;
        constexpr double two_pi = 0x1.921fb54442d1cp+2;
        const double angle = two_pi / step;
        const double sine = ::sin(0.5 * angle);
        const double wpr = (sine * -2.0) * sine;
        const double wpi = ::sin(angle);
        double wr = 1, wi = 0;
        for (int m = 0; m < half; ++m) {
            for (int i = m; i < n; i += step) {
                const auto other = a[i + half];
                const double tr = wr * other.real - wi * other.imag;
                const double ti = wr * other.imag + wi * other.real;
                a[i + half] = {a[i].real - tr, a[i].imag - ti};
                a[i] = {tr + a[i].real, ti + a[i].imag};
            }
            const double old_wr = wr;
            wr = (wr * wpr - wi * wpi) + wr;
            wi = wi * wpr + old_wr * wpi + wi;
        }
        half = step;
    }
}

/// Transform both axes of the rectangular potential grid using caller scratch space.
void portable_transform_potential_grid(ComplexValue* grid, int nx, int ny, ComplexValue* scratch) {
    const int stride = ny + 1;
    const int len_y = 2 * ny, len_x = 2 * nx;
    static double tw_r_y[2048], tw_i_y[2048], tw_r_x[2048], tw_i_x[2048];
    static int cached_len_y = 0, cached_len_x = 0;
    const bool cached_y = len_y > 1 && len_y <= 2048;
    const bool cached_x = len_x > 1 && len_x <= 2048;
    if (cached_y && cached_len_y != len_y) {
        portable_build_fft_twiddles(len_y, tw_r_y, tw_i_y);
        cached_len_y = len_y;
    }
    for (int x = 0; x <= nx; ++x) {
        for (int y = 0; y <= ny; ++y)
            scratch[y] = grid[x * stride + y];
        for (int y = ny + 1; y < len_y; ++y)
            scratch[y] = grid[x * stride + len_y - y];
        if (cached_y)
            portable_potential_fft_twiddled(scratch, len_y, tw_r_y, tw_i_y);
        else
            portable_potential_fft(scratch, len_y);
        for (int y = 0; y <= ny; ++y)
            grid[x * stride + y] = scratch[y];
    }
    const double* rx = tw_r_x;
    const double* ix = tw_i_x;
    if (cached_x) {
        if (len_x == len_y && cached_y) {
            rx = tw_r_y;
            ix = tw_i_y;
        } else {
            if (cached_len_x != len_x) {
                portable_build_fft_twiddles(len_x, tw_r_x, tw_i_x);
                cached_len_x = len_x;
            }
        }
    }
    for (int y = 0; y <= ny; ++y) {
        for (int x = 0; x <= nx; ++x)
            scratch[x] = grid[x * stride + y];
        for (int x = nx + 1; x < len_x; ++x)
            scratch[x] = grid[(len_x - x) * stride + y];
        if (cached_x)
            portable_potential_fft_twiddled(scratch, len_x, rx, ix);
        else
            portable_potential_fft(scratch, len_x);
        for (int x = 0; x <= nx; ++x)
            grid[x * stride + y] = scratch[x];
    }
}

/// Allocate and release scratch storage around the two-dimensional transform.
void portable_transform_potential_grid_allocated(ComplexValue* grid, int nx, int ny,
                                                 SolverMemory memory) {
    auto* scratch = static_cast<ComplexValue*>(memory.arrays.get(
        static_cast<unsigned>(reasitic::reference_numerics() ? nx : (nx > ny ? nx : ny)) * 32u));
    for (int i = 0; i < 2 * nx; ++i)
        scratch[i] = {0, 0};
    if (!scratch)
        lapack::application_fatal_error("Unable to allocate enough memory for FFT.");
    portable_transform_potential_grid(grid, nx, ny, scratch);
    memory.put(scratch);
}

namespace {

/// Evaluate the layer attenuation factor in binary64.
double portable_potential_tanh(double x) {
    return ::tanh(x);
}

struct Transfer {
    ComplexValue u, v;
};

/// Accumulate the layer transfer in the chosen vertical direction.
Transfer potential_transfer(bool down, int first, int last, double k,
                            const PotentialLayers& layers) {
    const auto* z = layers.depths;
    const double initial = portable_potential_tanh(
        static_cast<double>(k) *
        (down ? static_cast<double>(z[last + 1]) - z[last] : static_cast<double>(z[0]) - z[1]));
    Transfer state = down ? Transfer{{1, 0}, {initial, 0}} : Transfer{{initial, 0}, {1, 0}};
    for (int i = down ? last - 1 : 1; down ? i >= first : i <= last; down ? --i : ++i) {
        const double argument =
            static_cast<double>(k) *
            (down ? static_cast<double>(z[i + 1]) - z[i] : static_cast<double>(z[i]) - z[i + 1]);
        const auto q = divide(layers.coefficients[i], layers.coefficients[down ? i + 1 : i - 1]);
        const double t = portable_potential_tanh(argument);
        const double qr = q.real, qi = q.imag, ur = state.u.real, ui = state.u.imag,
                     vr = state.v.real, vi = state.v.imag;
        const double pr = qr * vr - qi * vi, pi = qr * vi + qi * vr;
        const ComplexValue u{binary64(ur + (qr * t * vr - qi * t * vi)),
                             binary64(qi * t * vr + qr * t * vi + ui)};
        const ComplexValue v{binary64(static_cast<double>(t) * ur + pr),
                             binary64(static_cast<double>(t) * ui + pi)};
        state = {u, v};
    }
    return state;
}
} // namespace

/// Evaluate the transfer toward the upper boundary.
ComplexValue portable_potential_transfer_up(int last, double k, const PotentialLayers& layers) {
    const auto state = potential_transfer(false, 0, last, k, layers);
    return divide(state.u, state.v);
}

/// Evaluate the transfer toward the lower boundary.
ComplexValue portable_potential_transfer_down(int first, int last, double k,
                                              const PotentialLayers& layers) {
    const auto state = potential_transfer(true, first, last, k, layers);
    return divide(state.u, state.v);
}

/// Compute the upward transfer at the source height.
ComplexValue portable_potential_source_up(int source, double k, double height,
                                          const PotentialTableLayers& layers) {
    const double saved = binary64(layers.depths[source + 1]);
    layers.depths[source + 1] = binary64(height);
    const auto state = potential_transfer(false, 0, source, k, layers.view());
    layers.depths[source + 1] = saved;
    return state.u;
}

/// Compute the downward transfer at the source height.
ComplexValue portable_potential_source_down(int source, int last, double k, double height,
                                            const PotentialTableLayers& layers) {
    const double saved = binary64(layers.depths[source]);
    layers.depths[source] = binary64(height);
    const auto state = potential_transfer(true, source, last, k, layers.view());
    layers.depths[source] = saved;
    return state.u;
}

namespace {
struct SpectralExtended {
    double real, imag;
};

/// Unpack a complex coefficient into spectral components.
SpectralExtended ext(ComplexValue z) {
    return {z.real, z.imag};
}

/// Evaluate the bounded hyperbolic cosine for the selected rounding path.
double spectral_cosh(double x, bool rounded = false) {
    if (x > 500.)
        return 1e15;
    if (rounded)
        x = binary64(x);
    const double e = ::exp(x);
    return binary64(0.5 * (1. / e + e));
}

/// Combine upper and lower spectral responses with the interface ratio.
ComplexValue spectral_combine(double s, ComplexValue ratio, ComplexValue upper, ComplexValue lower,
                              ComplexValue top, ComplexValue bottom, double ta, double tb,
                              double tc, bool down) {
    const auto r = ext(ratio), u = ext(upper), d = ext(lower), t = ext(top), b = ext(bottom);
    const double pr = binary64(binary64(u.real * b.real) - u.imag * b.imag);
    const double pi = u.imag * b.real + binary64(u.real * b.imag);
    const double qr = d.real * t.real - d.imag * t.imag, qi = d.real * t.imag + d.imag * t.real;
    const double cr = b.real * t.real - b.imag * t.imag, ci = t.imag * b.real + b.imag * t.real;
    const double sr = binary64(binary64(static_cast<double>(s) * r.real) - 0. * r.imag);
    const double si = binary64(static_cast<double>(s) * r.imag + r.real * 0.);
    const double up_weight = down ? tb : ta, down_weight = down ? ta : tb;
    const double real_sum =
        ((pr * up_weight + qr * down_weight) + static_cast<double>(binary64(cr * tb)) * ta) +
        (d.real * u.real - d.imag * u.imag);
    const double imag_sum = ((pi * up_weight + qi * down_weight) + (ci * tb) * ta) +
                            (d.imag * u.real + binary64(d.real * u.imag));
    const ComplexValue numerator{binary64(binary64(sr * real_sum) - si * imag_sum),
                                 binary64(imag_sum * sr + real_sum * si)};
    const ComplexValue denominator{
        binary64(((qr - pr) + cr * tc) - ((tc * d.real) * u.real - (tc * d.imag) * u.imag)),
        binary64(((qi - binary64(pi)) + static_cast<double>(binary64(ci)) * tc) -
                 ((tc * d.imag) * u.real + (tc * d.real) * u.imag))};
    return divide(numerator, denominator);
}

/// Propagate a spectral component between source and target layers.
ComplexValue spectral_kernel(bool down, int source, int target, int last, double k,
                             double source_height, double target_height,
                             const PotentialTableLayers& layers) {
    const auto* z = layers.depths;
    const auto* c = layers.coefficients;
    const double ta = portable_potential_tanh(
        static_cast<double>(k) * (down ? static_cast<double>(z[target]) - target_height
                                       : static_cast<double>(z[target + 1]) - target_height));
    const double tb = portable_potential_tanh(
        static_cast<double>(k) * (down ? static_cast<double>(z[target + 1]) - source_height
                                       : static_cast<double>(z[target]) - source_height));
    const double tc = portable_potential_tanh(static_cast<double>(k) *
                                              (static_cast<double>(z[target + 1]) - z[target]));
    double scale = 1;
    for (int i = down ? target : source; i <= (down ? source : target); ++i) {
        const double a =
            spectral_cosh(static_cast<double>(k) * (static_cast<double>(z[0]) - z[i + 1]));
        const double b = spectral_cosh(static_cast<double>(k) * (static_cast<double>(z[0]) - z[i]));
        const double d =
            spectral_cosh(static_cast<double>(k) * (static_cast<double>(z[i + 1]) - z[i]), true);
        scale = binary64((static_cast<double>(a) / (static_cast<double>(b) * d)) * scale);
    }
    ComplexValue top{0, 0}, bottom{0, 0}, lower{1, 0};
    if (target == last)
        top = divide(c[target], c[target - 1]);
    else {
        if (target != 0)
            top = divide(c[target], c[target - 1]);
        bottom = divide(c[target], c[target + 1]);
        lower = portable_potential_transfer_down(target + 1, last, k, layers.view());
    }
    const auto upper = portable_potential_transfer_up(target - 1, k, layers.view());
    const ComplexValue ratio =
        (source == target)
            ? ComplexValue{1, 0}
            : divide(down ? portable_potential_source_down(source, last, k, source_height, layers)
                          : portable_potential_source_up(source, k, source_height, layers),
                     down ? portable_potential_source_down(target, last, k, source_height, layers)
                          : portable_potential_source_up(target, k, source_height, layers));
    auto value = spectral_combine(scale, ratio, upper, lower, top, bottom, ta, tb, tc, down);
    const double first = spectral_cosh(static_cast<double>(k) *
                                       (down ? static_cast<double>(z[target]) - target_height
                                             : static_cast<double>(z[source]) - source_height));
    value = {
        binary64(static_cast<double>(value.real) * first - static_cast<double>(value.imag) * 0.),
        binary64(static_cast<double>(value.imag) * first + static_cast<double>(value.real) * 0.)};
    const double second = spectral_cosh(static_cast<double>(k) *
                                        (static_cast<double>(z[0]) - z[down ? target : source]));
    const double third = spectral_cosh(
        static_cast<double>(k) * (static_cast<double>(z[0]) - z[(down ? source : target) + 1]));
    const double weight = static_cast<double>(second) / third;
    value = {
        binary64(static_cast<double>(value.real) * weight - static_cast<double>(value.imag) * 0.),
        binary64(static_cast<double>(value.imag) * weight + static_cast<double>(value.real) * 0.)};
    const double final = spectral_cosh(static_cast<double>(k) *
                                       (static_cast<double>(z[(down ? source : target) + 1]) -
                                        (down ? source_height : target_height)));
    const double real =
        static_cast<double>(value.real) * final - static_cast<double>(value.imag) * 0.;
    const double imag = 0. * value.real + static_cast<double>(value.imag) * final;
    const ComplexValue weighted{binary64(real * c[target].real - imag * c[target].imag),
                                binary64(static_cast<double>(c[target].imag) * binary64(real) +
                                         static_cast<double>(c[target].real) * imag)};
    return divide(weighted, {k, 0});
}
} // namespace

/// Evaluate the downward branch of the spectral Green kernel.
ComplexValue portable_potential_spectral_a(int source, int target, int last, double k,
                                           double source_height, double target_height,
                                           const PotentialTableLayers& layers) {
    return spectral_kernel(true, source, target, last, k, source_height, target_height, layers);
}

/// Evaluate the upward branch of the spectral Green kernel.
ComplexValue portable_potential_spectral_b(int source, int target, int last, double k,
                                           double source_height, double target_height,
                                           const PotentialTableLayers& layers) {
    return spectral_kernel(false, source, target, last, k, source_height, target_height, layers);
}

/// Fill the two-dimensional grid and reflected axis tables for a metal pair.
void portable_generate_potential_tables(int source, int target, const PotentialTableGeometry& g,
                                        PotentialTableOutput out, SolverMemory memory,
                                        WarningSink status) {

    constexpr double pi = 0x1.921fb54442d18p+1;
    const double ewald_sigma = 0.1 * (g.width < g.height ? g.width : g.height);
    /// Apply the high-wave-number Ewald weight to the slab response.
    const auto physics_sample = [&](double k) -> ComplexValue {
        const double ks = k * ewald_sigma;
        const double w_hi = ks < 10.0 ? (1.0 - ::exp(-(ks * ks))) : 1.0;
        const ComplexValue v =
            physics_green_3d(source, target, g.metals, g.layers.view(), g.layer_count, k);
        return {v.real * w_hi, v.imag * w_hi};
    };
    const bool use_physics = reasitic::physics_mode();
    /// Choose the slab or legacy Green kernel for one spectral sample.
    const auto sample = [&](double k, bool y_axis) {
        if (use_physics)
            return physics_sample(k);
        const auto& sm = g.metals[source];
        const auto& tm = g.metals[target];
        const int sl = *reinterpret_cast<const int*>(sm.prefix + 0xa0),
                  tl = *reinterpret_cast<const int*>(tm.prefix + 0xa0);
        double sh = *reinterpret_cast<const double*>(sm.prefix + 0xa8),
               th = *reinterpret_cast<const double*>(tm.prefix + 0xa8);
        const bool a = sh < th;
        if (source != target) {
            // The Y-axis code applies the opposite half-thickness offsets
            // from the combined-grid and X-axis paths in the original.
            if (a != y_axis) {
                sh = binary64(sh + 0.5 * sm.thickness);
                th = binary64(th - 0.5 * tm.thickness);
            } else {
                sh = binary64(sh - 0.5 * sm.thickness);
                th = binary64(th + 0.5 * tm.thickness);
            }
        }
        return a ? portable_potential_spectral_a(sl, tl, g.layer_count - 1, k, sh, th, g.layers)
                 : portable_potential_spectral_b(sl, tl, g.layer_count - 1, k, sh, th, g.layers);
    };
    status.emit("Calculating Green Function...");
    const int stride = g.ny + 1;
    const bool square = (g.nx == g.ny && g.width == g.height);
    const auto& sm_h = g.metals[source];
    const auto& tm_h = g.metals[target];
    const int sl_h = *reinterpret_cast<const int*>(sm_h.prefix + 0xa0),
              tl_h = *reinterpret_cast<const int*>(tm_h.prefix + 0xa0);
    double sh_xy = *reinterpret_cast<const double*>(sm_h.prefix + 0xa8),
           th_xy = *reinterpret_cast<const double*>(tm_h.prefix + 0xa8);
    const bool a_xy = sh_xy < th_xy;
    if (source != target) {
        if (a_xy) {
            sh_xy += 0.5 * sm_h.thickness;
            th_xy -= 0.5 * tm_h.thickness;
        } else {
            sh_xy -= 0.5 * sm_h.thickness;
            th_xy += 0.5 * tm_h.thickness;
        }
    }
    for (int x = 0; x <= g.nx; ++x) {
        out.xy[x * stride] = {0, 0};
        out.xy[x * stride + g.ny] = {0, 0};
    }
    for (int y = 1; y < g.ny; ++y) {
        out.xy[y] = {0, 0};
        out.xy[g.nx * stride + y] = {0, 0};
    }
    const double pi_over_w = pi / g.width, pi_over_h = pi / g.height;
    bool used_spline = false;
#if REASITIC_OPT_POTENTIAL_SPLINE
    if (!reasitic::reference_numerics() && g.nx > 2 && g.ny > 2) {
        const long long nx_int = g.nx - 1, ny_int = g.ny - 1;
        const long long direct_evals = square ? (nx_int * (nx_int + 1)) / 2 : nx_int * ny_int;
        if (direct_evals > 512) {
            constexpr int P = 64;
            const double k_min = ::sqrt(pi_over_w * pi_over_w + pi_over_h * pi_over_h);
            const double kx_max = static_cast<double>(nx_int) * pi_over_w,
                         ky_max = static_cast<double>(ny_int) * pi_over_h;
            const double k_max = ::sqrt(kx_max * kx_max + ky_max * ky_max);
            const double u0 = ::sqrt(::sqrt(::sqrt(k_min))), u1 = ::sqrt(::sqrt(::sqrt(k_max)));
            if (__builtin_isfinite(u0) && __builtin_isfinite(u1) && u1 > u0) {
                ComplexValue panels[P][8];
                const double du = (u1 - u0) / static_cast<double>(P);
                const double half_du = 0.5 * du;
                bool ok = true;
                for (int p = 0; p < P && ok; ++p) {
                    const double mid = u0 + (static_cast<double>(p) + 0.5) * du;
                    ComplexValue vals[8];
                    for (int j = 0; j < 8; ++j) {
                        const double u = mid + half_du * cheb8_x[j];
                        const double u2 = u * u, u4 = u2 * u2, kj = u4 * u4;
                        const auto z =
                            use_physics
                                ? physics_sample(kj)
                                : (a_xy ? portable_potential_spectral_a(sl_h, tl_h,
                                                                        g.layer_count - 1, kj,
                                                                        sh_xy, th_xy, g.layers)
                                        : portable_potential_spectral_b(sl_h, tl_h,
                                                                        g.layer_count - 1, kj,
                                                                        sh_xy, th_xy, g.layers));
                        vals[j] = {kj * z.real, kj * z.imag};
                        if (!__builtin_isfinite(vals[j].real) ||
                            !__builtin_isfinite(vals[j].imag)) {
                            ok = false;
                            break;
                        }
                    }
                    if (!ok)
                        break;
                    for (int m = 0; m < 8; ++m) {
                        double sr = 0.0, si = 0.0;
                        for (int j = 0; j < 8; ++j) {
                            sr += vals[j].real * cheb8_w[m][j];
                            si += vals[j].imag * cheb8_w[m][j];
                        }
                        panels[p][m] = {sr, si};
                    }
                }
                if (ok) {
                    const double inv_du = static_cast<double>(P) / (u1 - u0);
                    for (int x = 1; x < g.nx; ++x) {
                        const double kx = static_cast<double>(x) * pi_over_w;
                        const double kx2 = kx * kx;
                        const double x2 = static_cast<double>(x) * static_cast<double>(x);
                        const int y_start = square ? x : 1;
                        for (int y = y_start; y < g.ny; ++y) {
                            const double ky = static_cast<double>(y) * pi_over_h;
                            const double k = ::sqrt(kx2 + ky * ky);
                            const double u = ::sqrt(::sqrt(::sqrt(k)));
                            const double pos = (u - u0) * inv_du;
                            int idx = static_cast<int>(pos);
                            if (idx < 0)
                                idx = 0;
                            else if (idx >= P)
                                idx = P - 1;
                            const double s = 2.0 * (pos - static_cast<double>(idx)) - 1.0;
                            const ComplexValue* c = panels[idx];
                            using namespace reasitic::simd;
                            const f64x2 vs = f64x2_splat(s), vs2 = f64x2_splat(s + s);
                            f64x2 b1 = f64x2_load(&c[7].real), b2 = f64x2_zero();
                            for (int m = 6; m >= 1; --m) {
                                const f64x2 b0 = f64x2_add(f64x2_sub(f64x2_mul(vs2, b1), b2),
                                                           f64x2_load(&c[m].real));
                                b2 = b1;
                                b1 = b0;
                            }
                            f64x2 val =
                                f64x2_add(f64x2_sub(f64x2_mul(vs, b1), b2), f64x2_load(&c[0].real));
                            const double denom =
                                k * x2 * (static_cast<double>(y) * static_cast<double>(y));
                            val = f64x2_div(val, f64x2_splat(denom));
                            f64x2_store(&out.xy[x * stride + y].real, val);
                            if (square && y != x)
                                f64x2_store(&out.xy[y * stride + x].real, val);
                        }
                    }
                    used_spline = true;
                }
            }
        }
    }
#endif
    if (!used_spline) {
        for (int x = 1; x < g.nx; ++x) {
            const double kx = static_cast<double>(x) * pi_over_w;
            const double x2 = static_cast<double>(x) * static_cast<double>(x);
            const int y_start = square ? x : 1;
            for (int y = y_start; y < g.ny; ++y) {
                const double ky = static_cast<double>(y) * pi_over_h;
                const double k = ::sqrt(kx * kx + ky * ky);
                auto z = use_physics
                             ? physics_sample(k)
                             : (a_xy ? portable_potential_spectral_a(sl_h, tl_h, g.layer_count - 1,
                                                                     k, sh_xy, th_xy, g.layers)
                                     : portable_potential_spectral_b(sl_h, tl_h, g.layer_count - 1,
                                                                     k, sh_xy, th_xy, g.layers));
                const double denom = x2 * (static_cast<double>(y) * static_cast<double>(y));
                z = {z.real / denom, z.imag / denom};
                out.xy[x * stride + y] = z;
                if (square && y != x)
                    out.xy[y * stride + x] = z;
            }
        }
    }
    status.emit("Computing FFTs...            ");
    portable_transform_potential_grid_allocated(out.xy, g.nx, g.ny, memory);
    for (int x = 0; x <= g.nx; ++x) {
        auto& z = out.x[x];
        if (x == 0 || x == g.nx) {
            z = {0, 0};
            continue;
        }
        z = sample(binary64((static_cast<double>(x) * pi) / g.width), false);
        const ComplexValue divisor{static_cast<double>(x), 0};
        z = divide(z, divisor);
        z = divide(z, divisor);
    }
    for (int y = 0; y <= g.ny; ++y) {
        auto& z = out.y[y];
        if (y == 0 || y == g.ny) {
            z = {0, 0};
            continue;
        }
        z = sample(binary64((static_cast<double>(y) * pi) / g.height), true);
        const ComplexValue divisor{static_cast<double>(y), 0};
        z = divide(z, divisor);
        z = divide(z, divisor);
    }
    for (int x = g.nx; x < 2 * g.nx; ++x)
        out.x[x] = out.x[2 * g.nx - x];
    for (int y = g.ny; y < 2 * g.ny; ++y)
        out.y[y] = out.y[2 * g.ny - y];
    portable_potential_fft(out.x, 2 * g.nx);
    portable_potential_fft(out.y, 2 * g.ny);
}

} // namespace reasitic::portable_green

namespace reasitic {
namespace {
unsigned g_active_potential_metal_mask = ~0u;

struct EwaldLowKSlot {
    bool valid = false;
    int m_lo = 0, m_hi = 0, layer_count = 0;
    double sigma = 0.0, r_max = 0.0;
    unsigned long long key_hash = 0;
    asitic::ComplexValue tab[256];
};

EwaldLowKSlot g_ewald_cache[8]{};
int g_ewald_next = 0;

/// Hash the metal pair, stack and smoothing parameters for low-frequency reuse.
unsigned long long hash_ewald_key(int lo, int hi, int lc, double sigma,
                                  const asitic::PotentialGeometry& g) {
    unsigned long long h = 14695981039346656037ULL;
    /// Include the raw bytes of a cache-key field in the running hash.
    auto mix = [&](const void* p, unsigned n) {
        const auto* b = static_cast<const unsigned char*>(p);
        for (unsigned i = 0; i < n; ++i) {
            h ^= b[i];
            h *= 1099511628211ULL;
        }
    };
    mix(&lo, 4);
    mix(&hi, 4);
    mix(&lc, 4);
    mix(&sigma, 8);
    mix(g.layers.coefficients, static_cast<unsigned>(lc) * 16u);
    mix(g.layers.depths, static_cast<unsigned>(lc + 1) * 8u);
    const auto ev = engine_view();
    if (ev.substrate && lc > 0 && lc <= ev.substrate_count)
        mix(ev.substrate[lc - 1].prefix + 4, 8u);
    mix(&g.metals[lo], 236u);
    if (hi != lo)
        mix(&g.metals[hi], 236u);
    return h;
}
} // namespace

/// Restrict potential table generation to the supplied metal mask.
void set_active_potential_metal_mask(unsigned mask) {
    g_active_potential_metal_mask = mask;
}

/// Read the current metal mask for potential table generation.
unsigned active_potential_metal_mask() {
    return g_active_potential_metal_mask;
}

/// Generate the potential tables using the current physics and metal selection.
void generate_portable_potential_tables(int source, int target,
                                        const asitic::PotentialTableGeometry& g,
                                        asitic::PotentialTableOutput out,
                                        asitic::SolverMemory memory, asitic::WarningSink status) {
#if REASITIC_OPT_ACTIVE_METALS
    if (!reasitic::reference_numerics()) {
        const unsigned mask = g_active_potential_metal_mask;
        if (source >= 0 && source < 32 && target >= 0 && target < 32) {
            if (((mask >> source) & 1u) == 0u || ((mask >> target) & 1u) == 0u)
                return;
        }
    }
#endif
    portable_green::portable_generate_potential_tables(source, target, g, out, memory, status);
}

/// Integrate the low-wave-number contribution between two potential contacts.
asitic::ComplexValue portable_potential_low_k(const asitic::PotentialContact& a,
                                              const asitic::PotentialContact& b,
                                              const asitic::PotentialGeometry& g) {
    const int lc = engine_view().substrate_count;
    const int lo = a.metal <= b.metal ? a.metal : b.metal,
              hi = a.metal <= b.metal ? b.metal : a.metal;
    const double sigma = 0.1 * (g.width < g.height ? g.width : g.height);
    const double r_max = ::sqrt(g.width * g.width + g.height * g.height);
    const unsigned long long kh = hash_ewald_key(lo, hi, lc, sigma, g);
    EwaldLowKSlot* slot = nullptr;
    for (int i = 0; i < 8; ++i) {
        auto& s = g_ewald_cache[i];
        if (s.valid && s.key_hash == kh && s.m_lo == lo && s.m_hi == hi && s.layer_count == lc &&
            s.sigma == sigma && s.r_max == r_max) {
            slot = &s;
            break;
        }
    }
    if (!slot) {
        slot = &g_ewald_cache[g_ewald_next];
        g_ewald_next = (g_ewald_next + 1) & 7;
        slot->valid = true;
        slot->m_lo = lo;
        slot->m_hi = hi;
        slot->layer_count = lc;
        slot->sigma = sigma;
        slot->r_max = r_max;
        slot->key_hash = kh;
        constexpr int nk = 128;
        const double kmax = 5.5 / sigma, ds = 1.0 / static_cast<double>(nk);
        constexpr double inv_2pi = 0.15915494309189533577;
        double ks[nk], wr[nk], wi[nk];
        for (int q = 0; q < nk; ++q) {
            const double s = (static_cast<double>(q) + 0.5) * ds;
            const double k = kmax * s * s * s, dk = 3.0 * kmax * s * s * ds;
            const double ks_val = k * sigma, wt = ::exp(-(ks_val * ks_val)) * k * dk * inv_2pi;
            const auto gv = portable_green::physics_green_3d(lo, hi, g.metals, g.layers, lc, k);
            ks[q] = k;
            wr[q] = gv.real * wt;
            wi[q] = gv.imag * wt;
        }
        const double dr = r_max / 255.0;
        for (int ir = 0; ir < 256; ++ir) {
            const double rho = static_cast<double>(ir) * dr;
            double sr = 0.0, si = 0.0;
            for (int q = 0; q < nk; ++q) {
                const double jv = portable_green::j0_ewald(ks[q] * rho);
                sr += wr[q] * jv;
                si += wi[q] * jv;
            }
            slot->tab[ir] = {sr, si};
        }
    }
    // 2x2 Gauss-Legendre integration over contact rectangles a and b.
    constexpr double g2[2] = {0.21132486540518713, 0.7886751345948129};
    const double dx_cell = g.width / static_cast<double>(g.nx),
                 dy_cell = g.height / static_cast<double>(g.ny);
    const double ax0 = a.x0 * dx_cell, aw = (a.x1 - a.x0) * dx_cell, ay0 = a.y0 * dy_cell,
                 ah = (a.y1 - a.y0) * dy_cell;
    const double bx0 = b.x0 * dx_cell, bw = (b.x1 - b.x0) * dx_cell, by0 = b.y0 * dy_cell,
                 bh = (b.y1 - b.y0) * dy_cell;
    double ax[2] = {ax0 + g2[0] * aw, ax0 + g2[1] * aw},
           ay[2] = {ay0 + g2[0] * ah, ay0 + g2[1] * ah};
    double bx[2] = {bx0 + g2[0] * bw, bx0 + g2[1] * bw},
           by[2] = {by0 + g2[0] * bh, by0 + g2[1] * bh};
    const double inv_dr = 255.0 / r_max;
    double sr = 0.0, si = 0.0;
    for (int ia = 0; ia < 2; ++ia)
        for (int ja = 0; ja < 2; ++ja)
            for (int ib = 0; ib < 2; ++ib)
                for (int jb = 0; jb < 2; ++jb) {
                    const double ddx = ax[ia] - bx[ib], ddy = ay[ja] - by[jb];
                    const double pos = ::sqrt(ddx * ddx + ddy * ddy) * inv_dr;
                    int idx = static_cast<int>(pos);
                    double frac = pos - static_cast<double>(idx);
                    if (idx >= 255) {
                        idx = 254;
                        frac = 1.0;
                    }
                    sr += slot->tab[idx].real +
                          frac * (slot->tab[idx + 1].real - slot->tab[idx].real);
                    si += slot->tab[idx].imag +
                          frac * (slot->tab[idx + 1].imag - slot->tab[idx].imag);
                }
    return {sr * 0.0625, si * 0.0625};
}
} // namespace reasitic
