#include "extended_real.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
// 0x08061b84. Coplanar nonparallel case, not the orthogonal case
// suggested by the old symbol name. Orthogonal pairs are rejected earlier.
/// Compute mutual inductance for nonparallel segments lying in the same plane.
void planar_segment_mutual(const double* a, const double* b, double* out) {
    using x87::abs;
    using x87::atanh;
    using x87::binary64;
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    double d0 = binary64(distance(a + 3, b + 3));
    const double d1 = binary64(distance(a + 3, b));
    const double d2 = binary64(distance(a, b));
    const double d3 = binary64(distance(a, b + 3));
    const double la = binary64(distance(a, a + 3));
    const AsiticReal raw_lb = distance(b, b + 3);
    const double lb = binary64(raw_lb);
    const double p2 = binary64(static_cast<AsiticReal>(d3) * d3);
    const double q2 = binary64(static_cast<AsiticReal>(d2) * d2);
    const double diff = binary64(static_cast<AsiticReal>(p2) - static_cast<AsiticReal>(d2) * d2);
    const AsiticReal r2 = static_cast<AsiticReal>(d1) * d1;
    const AsiticReal s2 = static_cast<AsiticReal>(d0) * d0;
    const AsiticReal delta = (static_cast<AsiticReal>(diff) + r2) - s2;
    const double delta64 = binary64(delta);
    const AsiticReal magnitude = abs(delta);
    const AsiticReal a2 = static_cast<AsiticReal>(la) * la;
    const AsiticReal b2 = raw_lb * raw_lb;
    const AsiticReal cosine = magnitude / ((static_cast<AsiticReal>(la) + la) * lb);
    const double cosangle = binary64(
        x87::cos(binary64(x87::atan2(x87::sqrt(AsiticReal(1.0L) - cosine * cosine), cosine))));
    AsiticReal sum;
    if (abs(d0) < eps || abs(d1) < eps || abs(d2) < eps || abs(d3) < eps) {
        if (abs(d0) < eps)
            d0 = d2;
        else if (abs(d1) < eps)
            d0 = d3;
        else if (!(abs(d2) < eps) && abs(d3) < eps)
            d0 = d1;
        const double hb = binary64(atanh(lb / (static_cast<AsiticReal>(la) + d0)));
        const double ha = binary64(atanh(la / (static_cast<AsiticReal>(lb) + d0)));
        sum = static_cast<AsiticReal>(lb) * ha + static_cast<AsiticReal>(hb) * la;
    } else {
        AsiticReal v, w;
        if (delta64 > eps) {
            w = static_cast<AsiticReal>(diff) - b2;
            v = (static_cast<AsiticReal>(binary64(r2)) - q2) - a2;
        } else {
            v = (s2 - p2) - a2;
            w = (static_cast<AsiticReal>(q2) - p2) - b2;
        }
        const AsiticReal numerator = la * ((b2 + b2) * v + magnitude * w);
        const AsiticReal denominator =
            a2 * AsiticReal(4.0L) * b2 - static_cast<AsiticReal>(delta64) * delta64;
        const AsiticReal x = numerator / denominator;
        const AsiticReal y = (lb * (magnitude * v + w * (a2 + a2))) / denominator;
        const double hb0 = binary64(atanh(lb / (static_cast<AsiticReal>(d0) + d1)));
        const double hb1 = binary64(atanh(lb / (static_cast<AsiticReal>(d2) + d3)));
        const double ha0 = binary64(atanh(la / (delta64 > eps ? static_cast<AsiticReal>(d0) + d3
                                                              : static_cast<AsiticReal>(d1) + d2)));
        const double ha1 = binary64(atanh(la / (delta64 > eps ? static_cast<AsiticReal>(d1) + d2
                                                              : static_cast<AsiticReal>(d0) + d3)));
        sum = ((y + lb) * ha0 +
               (static_cast<AsiticReal>(hb0) * (x + la) - static_cast<AsiticReal>(hb1) * x)) -
              static_cast<AsiticReal>(ha1) * y;
    }
    *out = binary64((static_cast<AsiticReal>(cosangle) + cosangle) * sum);
}
} // namespace asitic
