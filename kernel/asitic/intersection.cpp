#include "extended_real.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
namespace {
/// Load and store a binary64 coordinate using the original rounding boundary.
double projection_load(const double& value) {
    double out;
#ifdef __EMSCRIPTEN__
    out = value;
#else
    asm volatile("fldl %1; fstpl %0" : "=m"(out) : "m"(value) : "st");
#endif
    return out;
}

/// Subtract projected coordinates before rounding the difference to binary64.
double projection_delta(const double& first, const double& second) {
    double out;
#ifdef __EMSCRIPTEN__
    out = x87::binary64(static_cast<AsiticReal>(first) - second);
#else
    asm volatile("fldl %1; fsubl %2; fstpl %0" : "=m"(out) : "m"(first), "m"(second) : "st");
#endif
    return out;
}
} // namespace

// 0x08063654. This is an intersection predicate, not an integrator.
/// Check segment intersection using the supplied projection history.
int segments_intersect_parametric(const double* p, const double* u, const double* q,
                                  const double* v, double length_a, double length_b,
                                  IntersectionHistory& history) {
    using x87::abs;
    using x87::binary64;
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    const double xy =
        binary64(static_cast<AsiticReal>(binary64(static_cast<AsiticReal>(v[0]) * u[1])) -
                 static_cast<AsiticReal>(u[0]) * v[1]);
    const double xz =
        binary64(static_cast<AsiticReal>(binary64(static_cast<AsiticReal>(v[0]) * u[2])) -
                 static_cast<AsiticReal>(u[0]) * v[2]);
    const double yz =
        binary64(static_cast<AsiticReal>(v[1]) * u[2] - static_cast<AsiticReal>(u[1]) * v[2]);
    if (abs(xy) < eps && abs(xz) < eps && abs(yz) < eps) {
        const bool x = abs(u[0]) > eps, y = abs(u[1]) > eps, z = abs(u[2]) > eps;
        const AsiticReal tx = x ? (static_cast<AsiticReal>(q[0]) - p[0]) / u[0] : 0;
        const AsiticReal ty = y ? (static_cast<AsiticReal>(q[1]) - p[1]) / u[1] : 0;
        const double tz = z ? binary64((static_cast<AsiticReal>(q[2]) - p[2]) / u[2]) : 0;
        bool collinear = false;
        if (x && y && z)
            collinear = abs(tx - ty) < eps && abs(tx - tz) < eps;
        else if (x && y)
            collinear = abs(tx - ty) < eps;
        else if (x && z)
            collinear = abs(tx - tz) < eps;
        else if (y && z)
            collinear = abs(ty - tz) < eps;
        else if (x)
            collinear = abs(static_cast<AsiticReal>(p[1]) - q[1]) < eps &&
                        abs(static_cast<AsiticReal>(p[2]) - q[2]) < eps;
        else if (y)
            collinear = abs(static_cast<AsiticReal>(p[0]) - q[0]) < eps &&
                        abs(static_cast<AsiticReal>(p[2]) - q[2]) < eps;
        else if (z)
            collinear = abs(static_cast<AsiticReal>(p[0]) - q[0]) < eps &&
                        abs(static_cast<AsiticReal>(p[1]) - q[1]) < eps;
        if (!collinear)
            return 0;
        unsigned k = 0;
        if (u[k] == 0) {
            k = 1;
            if (u[k] == 0)
                k = 2;
        }
        const AsiticReal delta = static_cast<AsiticReal>(q[k]) - p[k];
        const AsiticReal first = delta / u[k];
        const AsiticReal last = (static_cast<AsiticReal>(length_b) * v[k] + delta) / u[k];
        // Preserve the original asymmetric bounds, including last < length_b.
        return eps < first && first + eps < length_a && eps < last && last + eps < length_b;
    }
    unsigned i = 0, j = 1, k = 2;
    double det = xy;
    bool selected = abs(xy) > eps;
    if (!selected) {
        if (abs(xz) > eps) {
            j = 2;
            k = 1;
            det = xz;
            selected = true;
        } else if (abs(yz) > eps) {
            i = 1;
            j = 2;
            k = 0;
            det = yz;
            selected = true;
        }
        // Otherwise native retains the incoming projection slots and the XY
        // denominator, including when that denominator is NaN.
    }
    if (selected) {
        const unsigned axes[] = {i, j, k};
        double first[3], second[3];
        for (unsigned axis = 0; axis < 3; ++axis) {
            first[axis] = projection_load(u[axis]);
            second[axis] = projection_load(v[axis]);
        }
        for (unsigned axis = 0; axis < 3; ++axis)
            history.u[axis] = first[axes[axis]];
        for (unsigned axis = 0; axis < 3; ++axis)
            history.v[axis] = second[axes[axis]];
        for (unsigned axis = 0; axis < 3; ++axis)
            history.delta[axis] = projection_delta(q[axes[axis]], p[axes[axis]]);
    }
    const double di = history.delta[0], dj = history.delta[1], dk = history.delta[2];
    const AsiticReal t =
        (static_cast<AsiticReal>(dj) * history.v[0] - static_cast<AsiticReal>(di) * history.v[1]) /
        det;
    const AsiticReal s =
        (static_cast<AsiticReal>(dj) * history.u[0] - static_cast<AsiticReal>(di) * history.u[1]) /
        det;
    if (abs((t * history.u[2] - s * history.v[2]) - dk) > eps)
        return 0;
    return eps < t && t + eps < length_a && eps < s && s + eps < length_b;
}

/// Test for segment intersection with a fresh projection history.
int segments_intersect_parametric(const double* p, const double* u, const double* q,
                                  const double* v, double length_a, double length_b) {
    IntersectionHistory history{};
    return segments_intersect_parametric(p, u, q, v, length_a, length_b, history);
}
} // namespace asitic
