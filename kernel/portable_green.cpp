#include "portable_green.hpp"
#include "engine.hpp"
#include "asitic/impedance.hpp"
extern "C" {
void* malloc(__SIZE_TYPE__);
void free(void*);
double cos(double);
double sin(double);
double exp(double);
double expm1(double);
double sqrt(double);
}

namespace {
struct C {
    double r, i;
};

/// Return the magnitude of a real scalar.
inline double fabs_d(double x) {
    return x < 0.0 ? -x : x;
}

/// Add real and imaginary components independently.
inline C cadd(C a, C b) {
    return {a.r + b.r, a.i + b.i};
}

/// Multiply two complex amplitudes.
inline C cmul(C a, C b) {
    return {a.r * b.r - a.i * b.i, a.r * b.i + a.i * b.r};
}

/// Divide one complex amplitude by another.
inline C cdiv(C a, C b) {
    if (fabs_d(b.i) >= fabs_d(b.r)) {
        const double r = b.r / b.i, d = r * r * b.i + b.i;
        return {(a.r * r + a.i) / d, (a.i * r - a.r) / d};
    }
    const double r = b.i / b.r, d = r * r * b.r + b.r;
    return {(a.i * r + a.r) / d, (a.i - a.r * r) / d};
}

/// Choose the square root with nonnegative real part for a decaying wave.
inline C csqrt_nonneg_real(double re, double im) {
    const double ar = fabs_d(re), ai = fabs_d(im);
    double m;
    if (ar == 0.0 && ai == 0.0)
        return {0.0, 0.0};
    if (ar >= ai) {
        const double t = ai / ar;
        m = ar * sqrt(1.0 + t * t);
    } else {
        const double t = ar / ai;
        m = ai * sqrt(1.0 + t * t);
    }
    if (re > 0.0) {
        const double t = sqrt((m + re) * 0.5);
        return {t, (im / t) * 0.5};
    }
    double t = sqrt((m - re) * 0.5);
    if (im < 0.0)
        t = -t;
    return {(im / t) * 0.5, t};
}

/// Evaluate complex hyperbolic tangent for the layer recurrence.
inline C ctanh(double x, double y) {
    // For |x| >= 20, exp(-2|x|) < 4.3e-18 < 2^-57, so tanh(x + i*y) = sgn(x) to
    // full binary64 precision without cosh/sinh overflow.
    if (x >= 20.0)
        return {1.0, 0.0};
    if (x <= -20.0)
        return {-1.0, 0.0};
    const double e = exp(x), inv_e = 1.0 / e;
    const double sh = fabs_d(x) < 1e-4 ? 0.5 * (expm1(x) - expm1(-x)) : 0.5 * (e - inv_e);
    const double ch = 0.5 * (e + inv_e);
    const double cy = cos(y), sy = sin(y);
    return cdiv({sh * cy, ch * sy}, {ch * cy, sh * sy});
}

/// Approximate the order-zero Bessel function for radial integration.
inline double j0_approx(double x) {
    const double ax = fabs_d(x);
    if (ax < 8.0) {
        const double y = x * x;
        const double n =
            57568490574.0 +
            y * (-13362590354.0 +
                 y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))));
        const double d =
            57568490411.0 +
            y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y))));
        return n / d;
    }
    const double z = 8.0 / ax, y = z * z, xx = ax - 0.785398164;
    const double p =
        1.0 + y * (-0.1098628627e-2 +
                   y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
    const double q =
        -0.1562499995e-1 +
        y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934945152e-7)));
    return sqrt(0.636619772 / ax) * (cos(xx) * p - z * sin(xx) * q);
}

/// Compute the transverse electric reflection coefficient of the substrate stack.
///
/// Upward Wait/Sommerfeld TE reflection coefficient R_TE(k; omega) from bottom
/// PEC ground (z=0) through arbitrary M conductive/dielectric substrate layers.
inline C layered_te_reflection(double k, double wf, const double* d, const double* sig, int n_sub) {
    if (n_sub <= 0)
        return {-1.0, 0.0};
    const double k2 = k * k;
    C y{0.0, 0.0};
    for (int i = 0; i < n_sub; ++i) {
        const C g = csqrt_nonneg_real(k2, wf * sig[i]);
        const C t = ctanh(g.r * d[i], g.i * d[i]);
        if (i == 0)
            y = cdiv(g, t);
        else
            y = cmul(g, cdiv(cadd(y, cmul(g, t)), cadd(g, cmul(y, t))));
    }
    return cdiv({k - y.r, -y.i}, {k + y.r, y.i});
}

// Hoisted log(0x1.fffffep+127) = log(FLT_MAX), replacing per-call x87::log.
constexpr double k_kh_cutoff = 0x1.62e42feba39efp+6;
constexpr double k_factor = 0x1.08ef67ae4dd49p-17;         // 2*pi*mu0
constexpr double k_two_pi_1e_7 = 6.2831853071795864769e-7; // omega*mu0/(4*pi*f) = 2*pi*1e-7
} // namespace

namespace reasitic {
/// Evaluate the two-layer oscillating Green integrand including the inverse wave number.
double portable_green_oscillating_kernel(double k, double frequency, double layer1, double layer2,
                                         double depth, double height, double separation) {
    const double kh = k * height;
    if (kh >= k_kh_cutoff)
        return 0.0;
    const double k2 = k * k, wf = k_factor * frequency;
    const C a = csqrt_nonneg_real(k2, wf * layer1);
    const C b = csqrt_nonneg_real(k2, wf * layer2);
    const double sr = a.r * a.r - a.i * a.i, si = 2.0 * a.r * a.i;
    const C t = ctanh(depth * a.r, depth * a.i);
    const double diff = k - b.r, neg_bi = -b.i;
    const double base_r = a.r * diff - a.i * neg_bi, base_i = a.r * neg_bi + a.i * diff;
    const double kr = k * b.r, ki = k * b.i;
    const double nr = -sr + kr, ni = -si + ki;
    const C num{(nr * t.r - ni * t.i) + base_r, base_i + (ni * t.r + nr * t.i)};
    const double sum = k + b.r, dr = sr + kr, di = si + ki;
    const C den{(a.r * sum - a.i * b.i) + (dr * t.r - di * t.i),
                (sum * a.i + a.r * b.i) + (di * t.r + dr * t.i)};
    const double integrand = cdiv(num, den).i;
    return ((cos(k * separation) * integrand) * exp(-kh)) / k;
}

/// Evaluate single-layer exponential attenuation with a large-argument cutoff.
double portable_green_reflection_kernel(double k, double height) {
    const double kh = k * height;
    if (kh >= k_kh_cutoff)
        return 0.0;
    return exp(-kh);
}

/// Accumulate the layered substrate impedance correction into the strided matrix.
void portable_add_layered_eddy_3d(const asitic::InductanceContext& ctx, double frequency,
                                  double* z_matrix, int z_stride) {
    const auto engine = engine_view();
    const int C_cnt = ctx.group_count, S_cnt = ctx.segment_count;
    if (!z_matrix || C_cnt <= 0 || S_cnt <= 0 || !(frequency > 0.0) ||
        engine.substrate_count <= 0 || engine.metal_count <= 0)
        return;
    int min_layer = engine.substrate_count;
    for (int s = 0; s < S_cnt; ++s) {
        const int m = ctx.segments[s]->metal;
        if (m < 0 || m >= engine.metal_count)
            return;
        int lay = 0;
        __builtin_memcpy(&lay, engine.metals[m].prefix + 0xa0, 4);
        if (lay < min_layer)
            min_layer = lay;
    }
    if (min_layer < 0)
        min_layer = 0;
    double sub_d[32], sub_sig[32], layer_z0[33];
    layer_z0[0] = 0.0;
    for (int i = 0; i < engine.substrate_count; ++i) {
        layer_z0[i + 1] = layer_z0[i] + engine.substrate[i].thickness;
        if (i < min_layer) {
            sub_d[i] = engine.substrate[i].thickness * 1e-6;
            sub_sig[i] =
                engine.substrate[i].resistivity > 0.0 ? 1e6 / engine.substrate[i].resistivity : 0.0;
        }
    }
    const double z_sub = layer_z0[min_layer];
    double metal_h[32];
    int metal_uid[32], u_count = 0;
    double u_h[32];
    for (int m = 0; m < engine.metal_count; ++m) {
        int lay = 0;
        __builtin_memcpy(&lay, engine.metals[m].prefix + 0xa0, 4);
        const double h =
            (layer_z0[lay] + engine.metal_heights[m] + 0.5 * engine.metals[m].thickness - z_sub) *
            1e-6;
        metal_h[m] = h > 1e-9 ? h : 1e-9;
        metal_uid[m] = -1;
    }
    double xmin = 1e30, xmax = -1e30, ymin = 1e30, ymax = -1e30, h_min = 1e30;
    for (int s = 0; s < S_cnt; ++s) {
        const auto& seg = *ctx.segments[s];
        const int m = seg.metal;
        if (metal_uid[m] < 0) {
            metal_uid[m] = u_count;
            u_h[u_count++] = metal_h[m];
        }
        if (metal_h[m] < h_min)
            h_min = metal_h[m];
        const double hw = 0.5 * seg.width;
        for (int p = 0; p < 2; ++p) {
            const double px = seg.endpoints[3 * p], py = seg.endpoints[3 * p + 1];
            if (px - hw < xmin)
                xmin = px - hw;
            if (px + hw > xmax)
                xmax = px + hw;
            if (py - hw < ymin)
                ymin = py - hw;
            if (py + hw > ymax)
                ymax = py + hw;
        }
    }
    const double H_min = 2.0 * h_min;
    const double r_max =
        sqrt((xmax - xmin) * (xmax - xmin) + (ymax - ymin) * (ymax - ymin)) * 1e-6 + 1e-9;
    int nk = static_cast<int>(32.0 * r_max / H_min) + 1;
    if (nk < 128)
        nk = 128;
    else if (nk > 1024)
        nk = 1024;
    const double k_max = 26.0 / H_min, wf = k_factor * frequency;
    double k_arr[1024], w_arr[1024];
    C r_arr[1024];
    const double ds = 1.0 / static_cast<double>(nk);
    for (int q = 0; q < nk; ++q) {
        const double s = (static_cast<double>(q) + 0.5) * ds;
        const double k = k_max * s * s * s;
        k_arr[q] = k;
        w_arr[q] = 3.0 * k_max * s * s * ds;
        r_arr[q] = layered_te_reflection(k, wf, sub_d, sub_sig, min_layer);
    }
    constexpr int nr = 256;
    const int n_pairs = (u_count * (u_count + 1)) / 2;
    C* tables = static_cast<C*>(malloc(static_cast<__SIZE_TYPE__>(n_pairs * nr) * sizeof(C)));
    if (!tables)
        return;
    const double dr = r_max / static_cast<double>(nr - 1), inv_dr = 1.0 / dr;
    for (int u1 = 0, pidx = 0; u1 < u_count; ++u1)
        for (int u2 = u1; u2 < u_count; ++u2, ++pidx) {
            const double H = u_h[u1] + u_h[u2];
            double wr[1024], wi[1024];
            for (int q = 0; q < nk; ++q) {
                const double kh = k_arr[q] * H;
                const double e = kh < k_kh_cutoff ? exp(-kh) * w_arr[q] : 0.0;
                wr[q] = r_arr[q].r * e;
                wi[q] = r_arr[q].i * e;
            }
            C* tab = tables + pidx * nr;
            for (int ir = 0; ir < nr; ++ir) {
                const double rho = static_cast<double>(ir) * dr;
                double sr = 0.0, si = 0.0;
                for (int q = 0; q < nk; ++q) {
                    const double jv = j0_approx(k_arr[q] * rho);
                    sr += wr[q] * jv;
                    si += wi[q] * jv;
                }
                tab[ir] = {sr, si};
            }
        }
    // Precompute 4-point length x 2-point width Gauss-Legendre nodes per segment.
    constexpr double gl_x[4] = {-0.8611363115940526, -0.3399810435848563, 0.3399810435848563,
                                0.8611363115940526};
    constexpr double gl_w[4] = {0.3478548451374538, 0.6521451548625461, 0.6521451548625461,
                                0.3478548451374538};
    constexpr double inv_2sqrt3 = 0.28867513459481288;

    struct SegPts {
        double ux, uy, x[8], y[8], w[8];
        int uid;
        bool valid;
    };

    SegPts* pts = static_cast<SegPts*>(malloc(static_cast<__SIZE_TYPE__>(S_cnt) * sizeof(SegPts)));
    int* grp_off = static_cast<int*>(malloc(static_cast<__SIZE_TYPE__>(C_cnt + 1) * sizeof(int)));
    if (!pts || !grp_off) {
        free(tables);
        free(pts);
        free(grp_off);
        return;
    }
    grp_off[0] = 0;
    for (int g = 0; g < C_cnt; ++g)
        grp_off[g + 1] = grp_off[g] + 1 + ctx.extra_segments[g];
    for (int g = 0; g < C_cnt; ++g) {
        const double inv_br = 1.0 / static_cast<double>(grp_off[g + 1] - grp_off[g]);
        for (int s = grp_off[g]; s < grp_off[g + 1]; ++s) {
            const auto& seg = *ctx.segments[s];
            const double dx = (seg.endpoints[3] - seg.endpoints[0]) * 1e-6;
            const double dy = (seg.endpoints[4] - seg.endpoints[1]) * 1e-6;
            const double len = sqrt(dx * dx + dy * dy);
            auto& sp = pts[s];
            sp.uid = metal_uid[seg.metal];
            if (!(len > 1e-12)) {
                sp.valid = false;
                continue;
            }
            sp.valid = true;
            sp.ux = dx / len;
            sp.uy = dy / len;
            const double tx = -sp.uy * (seg.width * 1e-6 * inv_2sqrt3),
                         ty = sp.ux * (seg.width * 1e-6 * inv_2sqrt3);
            const double cx = 0.5 * (seg.endpoints[0] + seg.endpoints[3]) * 1e-6;
            const double cy = 0.5 * (seg.endpoints[1] + seg.endpoints[4]) * 1e-6;
            for (int a = 0; a < 4; ++a) {
                const double bx = cx + 0.5 * dx * gl_x[a], by = cy + 0.5 * dy * gl_x[a];
                const double wt = 0.25 * len * gl_w[a] * inv_br;
                sp.x[2 * a] = bx - tx;
                sp.y[2 * a] = by - ty;
                sp.w[2 * a] = wt;
                sp.x[2 * a + 1] = bx + tx;
                sp.y[2 * a + 1] = by + ty;
                sp.w[2 * a + 1] = wt;
            }
        }
    }
    const double prefactor = k_two_pi_1e_7 * frequency;
    for (int g1 = 0; g1 < C_cnt; ++g1)
        for (int g2 = g1; g2 < C_cnt; ++g2) {
            double sum_r = 0.0, sum_i = 0.0;
            for (int s1 = grp_off[g1]; s1 < grp_off[g1 + 1]; ++s1) {
                const auto& a = pts[s1];
                if (!a.valid)
                    continue;
                for (int s2 = grp_off[g2]; s2 < grp_off[g2 + 1]; ++s2) {
                    const auto& b = pts[s2];
                    if (!b.valid)
                        continue;
                    const double dot = a.ux * b.ux + a.uy * b.uy;
                    if (fabs_d(dot) < 1e-12)
                        continue;
                    const int lo = a.uid <= b.uid ? a.uid : b.uid,
                              hi = a.uid <= b.uid ? b.uid : a.uid;
                    const C* tab = tables + (lo * u_count - (lo * (lo - 1)) / 2 + (hi - lo)) * nr;
                    double acc_r = 0.0, acc_i = 0.0;
                    for (int p = 0; p < 8; ++p)
                        for (int q = 0; q < 8; ++q) {
                            const double ddx = a.x[p] - b.x[q], ddy = a.y[p] - b.y[q];
                            const double pos = sqrt(ddx * ddx + ddy * ddy) * inv_dr;
                            int idx = static_cast<int>(pos);
                            double frac = pos - static_cast<double>(idx);
                            if (idx >= nr - 1) {
                                idx = nr - 2;
                                frac = 1.0;
                            }
                            const double ww = a.w[p] * b.w[q];
                            acc_r += ww * (tab[idx].r + frac * (tab[idx + 1].r - tab[idx].r));
                            acc_i += ww * (tab[idx].i + frac * (tab[idx + 1].i - tab[idx].i));
                        }
                    sum_r += dot * acc_r;
                    sum_i += dot * acc_i;
                }
            }
            const double dR = -prefactor * sum_i, dX = prefactor * sum_r;
            double* c12 = z_matrix + 2 * (g1 + g2 * z_stride);
            c12[0] += dR;
            c12[1] += dX;
            if (g1 != g2) {
                double* c21 = z_matrix + 2 * (g2 + g1 * z_stride);
                c21[0] += dR;
                c21[1] += dX;
            }
        }
    free(grp_off);
    free(pts);
    free(tables);
}
} // namespace reasitic
