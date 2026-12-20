#include "extended_real.hpp"
#ifdef __EMSCRIPTEN__
#include "portable_gmd.hpp"
#include "numerical_policy.hpp"
#endif
#include "asitic/numerics.hpp"

namespace asitic {
// 0x080b3c94. Two-dimensional logarithmic antiderivative used in
// the geometric mean distance of rectangular wire cross sections.
/// Evaluate the logarithmic antiderivative for rectangular conductor cross sections.
AsiticReal cross_section_log_integral(double xd, double yd) {
    const AsiticReal x = xd, y = yd, x2 = x * x, y2 = y * y;
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    AsiticReal logarithmic, angular = AsiticReal(0.0L);
    if (x87::abs(x) > eps && x87::abs(y) > eps) {
        logarithmic = (x87::log(x2 + y2) * ((x2 * x2 - x2 * AsiticReal(6.0L) * y2) + y2 * y2)) /
                      AsiticReal(24.0L);
        const AsiticReal a = x87::atan2(y / x, AsiticReal(1.0L));
        const AsiticReal b = x87::atan2(x / y, AsiticReal(1.0L));
        angular = (-x * y * (x2 * a + y2 * b)) / AsiticReal(3.0L);
    } else {
        const AsiticReal square = x87::abs(x) > eps ? x2 : y2;
        if (x87::abs(x) > eps || x87::abs(y) > eps)
            logarithmic = (x87::log(square) * (square * square)) / AsiticReal(24.0L);
        else
            logarithmic = AsiticReal(0.0L);
    }
    return logarithmic + angular;
}

// 0x08063ca0. This returns a distance, not an inductance.
/// Return the geometric mean distance, using center distance in the far field.
AsiticReal effective_separation(double w1, double w2, double t1, double t2, double dx, double dy) {
#ifdef __EMSCRIPTEN__
    if (!reasitic::reference_numerics())
        return reasitic::geometric_mean_distance(w1, w2, t1, t2, dx, dy).distance;
#endif
    using x87::binary64;
    const AsiticReal x = dx, y = dy;
    const AsiticReal r = x87::sqrt(x * x + y * y);
    const AsiticReal ts = static_cast<AsiticReal>(t1) + t2;
    if (ts * AsiticReal(1.5L) < r && (static_cast<AsiticReal>(w1) + w2) * AsiticReal(1.5L) < r)
        return r;
    const AsiticReal ws = static_cast<AsiticReal>(w1) + w2;
    const AsiticReal wd = static_cast<AsiticReal>(w1) - w2;
    const AsiticReal td = static_cast<AsiticReal>(t1) - t2;
    const double xs[] = {binary64(wd * AsiticReal(0.5L) - x), binary64(-ws * AsiticReal(0.5L) - x),
                         binary64(ws * AsiticReal(0.5L) - x), binary64(-wd * AsiticReal(0.5L) - x)};
    const double ys[] = {binary64(td * AsiticReal(0.5L) - y), binary64(ts * AsiticReal(0.5L) - y),
                         binary64(-ts * AsiticReal(0.5L) - y),
                         binary64(-td * AsiticReal(0.5L) - y)};
    double rows[3] = {};
    AsiticReal last = 0;
    for (unsigned i = 0; i < 4; ++i) {
        const double v0 = binary64(cross_section_log_integral(xs[i], ys[0]));
        const double v1 = binary64(cross_section_log_integral(xs[i], ys[1]));
        const double v2 = binary64(cross_section_log_integral(xs[i], ys[2]));
        const AsiticReal v3 = cross_section_log_integral(xs[i], ys[3]);
        if (i == 0)
            rows[0] = binary64((static_cast<AsiticReal>(v0) - v1 - v2) + v3);
        if (i == 1)
            rows[1] = binary64(((-static_cast<AsiticReal>(v0) + v1) + v2) - binary64(v3));
        if (i == 2)
            rows[2] = binary64(((-static_cast<AsiticReal>(v0) + v1) + v2) - v3);
        if (i == 3)
            last = ((static_cast<AsiticReal>(v0) - v1) - v2) + binary64(v3);
    }
    const AsiticReal total = ((static_cast<AsiticReal>(rows[0]) + rows[1]) + rows[2]) + last;
    const AsiticReal volume = ((static_cast<AsiticReal>(w1) * w2) * t1) * t2;
    const AsiticReal offset = AsiticReal(0x1.0aaaaaaaaaaabp+1L); // original binary64 25/12
    return binary64(x87::exp((total * -AsiticReal(0.5L)) / volume - offset));
}
} // namespace asitic
