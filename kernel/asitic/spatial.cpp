#include "extended_real.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
/// Evaluate mutual inductance for two segments in three-dimensional space.
/// 0x080613bc. General spatial segment mutual-inductance formula.
void spatial_segment_mutual(const double* a, const double* b, double* out) {
    using x87::abs;
    using x87::atanh;
    using x87::binary64;
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    const double d0 = binary64(distance(a + 3, b + 3));
    const double d1 = binary64(distance(a + 3, b));
    const double d2 = binary64(distance(a, b));
    const double d3 = binary64(distance(a, b + 3));
    const double la = binary64(distance(a, a + 3));
    const double lb = binary64(distance(b, b + 3));
    const double p2 = binary64(static_cast<AsiticReal>(d3) * d3);
    const double q2 = binary64(static_cast<AsiticReal>(d2) * d2);
    const double diff = binary64(static_cast<AsiticReal>(p2) - static_cast<AsiticReal>(d2) * d2);
    const AsiticReal r2 = static_cast<AsiticReal>(d1) * d1;
    const AsiticReal s2 = static_cast<AsiticReal>(d0) * d0;
    const AsiticReal delta = (static_cast<AsiticReal>(diff) + r2) - s2;
    const double delta64 = binary64(delta);
    const AsiticReal magnitude = abs(delta);
    const AsiticReal cosine = magnitude / ((static_cast<AsiticReal>(la) + la) * lb);
    const double angle =
        binary64(x87::atan2(x87::sqrt(AsiticReal(1.0L) - cosine * cosine), cosine));
    const double c = binary64(x87::cos(angle)), s = binary64(x87::sin(angle));
    const AsiticReal a2 = static_cast<AsiticReal>(la) * la, b2 = static_cast<AsiticReal>(lb) * lb;
    AsiticReal v, w;
    if (delta64 > eps) {
        w = static_cast<AsiticReal>(diff) - b2;
        v = (static_cast<AsiticReal>(binary64(r2)) - q2) - a2;
    } else {
        v = (s2 - p2) - a2;
        w = (static_cast<AsiticReal>(q2) - p2) - b2;
    }
    const AsiticReal den = a2 * AsiticReal(4.0L) * b2 - static_cast<AsiticReal>(delta64) * delta64;
    const AsiticReal x = (la * (magnitude * w + (b2 + b2) * v)) / den;
    const AsiticReal y = (lb * (w * (a2 + a2) + magnitude * v)) / binary64(den);
    const AsiticReal h2 = (x + x) * y * c + (((delta64 > eps ? q2 : p2) - x * x) - y * y);
    const double h = binary64(x87::sqrt(h2));
    const AsiticReal n = c * h2;
    const AsiticReal xp = x + la;
    const double yp = binary64(y + lb);
    const double a0 = binary64(x87::atan2(
        xp * (y + lb) * s * s + n, static_cast<AsiticReal>(h) * (delta64 > eps ? d0 : d1) * s));
    const double a1 = binary64(
        x87::atan2(n + xp * y * s * s, static_cast<AsiticReal>(h) * (delta64 > eps ? d1 : d0) * s));
    const double a2angle = binary64(
        x87::atan2(n + x * y * s * s, static_cast<AsiticReal>(h) * (delta64 > eps ? d2 : d3) * s));
    const double a3 = binary64(
        x87::atan2(x * yp * s * s + n, static_cast<AsiticReal>(h) * (delta64 > eps ? d3 : d2) * s));
    const AsiticReal angular = ((static_cast<AsiticReal>(a0) - a1) + a2angle) - a3;
    const double hb0 = binary64(atanh(lb / (static_cast<AsiticReal>(d0) + d1)));
    const double hb1 = binary64(atanh(lb / (static_cast<AsiticReal>(d2) + d3)));
    const double ha0 = binary64(atanh(la / (delta64 > eps ? static_cast<AsiticReal>(d1) + d2
                                                          : static_cast<AsiticReal>(d0) + d3)));
    const double ha1 = binary64(atanh(la / (delta64 > eps ? static_cast<AsiticReal>(d0) + d3
                                                          : static_cast<AsiticReal>(d1) + d2)));
    const AsiticReal sum =
        static_cast<AsiticReal>(ha1) * yp +
        ((static_cast<AsiticReal>(hb0) * xp - static_cast<AsiticReal>(hb1) * x) - y * ha0);
    *out = binary64(((sum + sum) - (angular * h) / s) * c);
}
} // namespace asitic
