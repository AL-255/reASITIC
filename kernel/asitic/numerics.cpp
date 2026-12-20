#include "extended_real.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
/// Accumulate a three-dimensional dot product at extended precision.
AsiticReal dot(const double* a, const double* b) {
    return (static_cast<AsiticReal>(a[0]) * b[0] + static_cast<AsiticReal>(a[1]) * b[1]) +
           static_cast<AsiticReal>(a[2]) * b[2];
}

/// Compute the Euclidean length of a three-component vector.
AsiticReal norm(const double* v) {
    return x87::sqrt(dot(v, v));
}

/// Take the square root of the dot product of two vectors.
AsiticReal sqrt_dot(const double* a, const double* b) {
    return x87::sqrt(dot(a, b));
}

/// Compute the straight-line distance between two three-dimensional points.
AsiticReal distance(const double* a, const double* b) {
    const AsiticReal dx = static_cast<AsiticReal>(a[0]) - b[0];
    const AsiticReal dy = static_cast<AsiticReal>(a[1]) - b[1];
    const AsiticReal dz = static_cast<AsiticReal>(a[2]) - b[2];
    return x87::sqrt((dx * dx + dy * dy) + dz * dz);
}

/// Write the cross product in the original component order.
void cross(const double* a, const double* b, double* out) {
    // Store in original order: callers may alias out with either input.
    out[0] =
        x87::binary64(static_cast<AsiticReal>(a[1]) * b[2] - static_cast<AsiticReal>(a[2]) * b[1]);
    out[1] =
        x87::binary64(static_cast<AsiticReal>(a[2]) * b[0] - static_cast<AsiticReal>(a[0]) * b[2]);
    out[2] =
        x87::binary64(static_cast<AsiticReal>(a[0]) * b[1] - static_cast<AsiticReal>(a[1]) * b[0]);
}

/// Divide with the legacy saturation rules for nearly zero denominators.
AsiticReal clipped_divide(double numerator, double denominator) {
    const AsiticReal n = numerator, d = denominator;
    // The binary loads binary64 constants here, not decimal extended literals.
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    if (!(x87::abs(d) < eps))
        return n / d;
    if ((d < eps && n > eps) || (d < -eps && n < -eps))
        return AsiticReal(1e15L);
    if ((d < -eps && n > eps) || (d < eps && n > -eps))
        return -AsiticReal(1e15L);
    if (d < eps && n < eps)
        return AsiticReal(1.0L);
    return AsiticReal(1e15L);
}

/// Evaluate hyperbolic cotangent using a reduced exponential.
AsiticReal coth(double x) {
    const AsiticReal v = x;
    const AsiticReal exponent = -x87::abs(v + v) * x87::log2e();
    const AsiticReal integral = x87::round(exponent);
    const AsiticReal fractional = x87::pow2m1(exponent - integral);
    const AsiticReal small = x87::scale(fractional, integral);
    const AsiticReal base = x87::scale(AsiticReal(1.0L), integral);
    const AsiticReal em1 = (base - AsiticReal(1.0L)) + small;
    const AsiticReal sign = !(x <= 0) ? -AsiticReal(1.0L) : AsiticReal(1.0L);
    const double rounded = x87::binary64((em1 / (em1 + AsiticReal(2.0L))) * sign);
    return AsiticReal(1.0L) / static_cast<AsiticReal>(rounded);
}

/// Compute the self-inductance of a straight segment from its length and radius.
AsiticReal segment_self_inductance(double length, double radius) {
    const AsiticReal l = length;
    AsiticReal term = 0;
    if (!(l < AsiticReal(0x1.b7cdfd9d7bdbbp-34L))) {
        const AsiticReal a = l / static_cast<AsiticReal>(radius);
        const AsiticReal inv = AsiticReal(1.0L) / a;
        term = (x87::log(x87::sqrt(a * a + AsiticReal(1.0L)) + a) -
                x87::sqrt(inv * inv + AsiticReal(1.0L))) +
               inv;
    }
    return (l + l) * term;
}
} // namespace asitic
