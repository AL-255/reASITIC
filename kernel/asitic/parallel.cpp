#include "extended_real.hpp"
#include "numerical_policy.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
// 0x08062230. Despite its old decompiler name, this is the projected
// parallel-segment case table, not the general three-dimensional integral.
/// Evaluate mutual inductance by classifying the overlap of two parallel segments.
int parallel_segment_mutual(const double* a, const double* b, double* out, double sep) {
    using x87::abs;
    using x87::binary64;
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    double alo = a[0], ahi = a[3], bhi = b[3];
    AsiticReal ady = static_cast<AsiticReal>(a[4]) - a[1];
    AsiticReal bdy = static_cast<AsiticReal>(b[4]) - b[1];
    AsiticReal alen = static_cast<AsiticReal>(ahi) - alo;
    AsiticReal blo = b[0];
    AsiticReal bdx = static_cast<AsiticReal>(bhi) - blo;
    double blen = binary64(bdx);
    const double abs_adx = binary64(abs(alen));
    if (binary64(x87::sqrt(static_cast<AsiticReal>(abs_adx) * abs_adx + abs(ady) * abs(ady))) <
            eps ||
        x87::sqrt(abs(bdy) * abs(bdy) + abs(bdx) * abs(bdx)) < eps)
        return -1;
    if (abs(ady * binary64(bdy) + alen * blen) < eps) {
        *out = 0.0;
        return 0;
    }
    if (ahi < alo) {
        alen = static_cast<AsiticReal>(alo) - ahi;
        double tmp = ahi;
        ahi = alo;
        alo = tmp;
    }
    if (bhi < blo) {
        blo = bhi;
        blen = binary64(static_cast<AsiticReal>(b[0]) - blo);
        bhi = b[0];
    }
    /// Classify an endpoint against the projected span of the second segment.
    const auto classify = [&](double x) { return blo <= x ? (x <= bhi ? 2 : 1) : 0; };
    const int kind = classify(ahi) + 3 * classify(alo);
    AsiticReal ysep = abs(static_cast<AsiticReal>(a[1]) - b[1]);
    AsiticReal gmd_x = ysep;
    if (reasitic::physics_mode()) {
        // canonicalize_segment_pair puts 3D transverse distance sqrt(dy^2+dz^2) into b[1].
        // Recover horizontal separation dy = sqrt(max(0, ysep^2 - sep^2)) for GMD, while
        // keeping 3D transverse distance ysep for the collinear/overlap guards below.
        if (eps < sep) {
            const AsiticReal d2 = ysep * ysep - static_cast<AsiticReal>(sep) * sep;
            gmd_x = d2 > AsiticReal(0.0L) ? x87::sqrt(d2) : AsiticReal(0.0L);
        }
    } else if (eps < sep) {
        if (abs(ysep - sep) < eps)
            ysep = 0;
        else
            ysep = x87::sqrt(static_cast<AsiticReal>(sep) * sep + ysep * ysep);
        gmd_x = ysep;
    }
    const double radius =
        binary64(effective_separation(a[6], b[6], a[7], b[7], binary64(gmd_x), sep));
    /// Evaluate self-inductance using the effective cross-section separation.
    const auto self = [&](AsiticReal length) {
        return segment_self_inductance(binary64(length), radius);
    };
    /// Round a self-inductance term before combining segment contributions.
    const auto rounded_self = [&](AsiticReal length) {
        return static_cast<AsiticReal>(binary64(self(length)));
    };
    /// Evaluate the limiting expression for touching collinear segments.
    const auto adjacent = [&]() {
        const AsiticReal total = alen + blen;
        return x87::log(total / blen) * blen + alen * x87::log(total / alen);
    };
    /// Evaluate the collinear case with a positive gap.
    const auto collinear = [&](double gap) {
        const AsiticReal total = (alen + blen) + gap;
        const AsiticReal p = static_cast<AsiticReal>(gap) + alen;
        const AsiticReal q = static_cast<AsiticReal>(blen) + gap;
        return x87::log(static_cast<AsiticReal>(gap)) * gap +
               ((x87::log(total) * binary64(total) - p * x87::log(p)) - q * x87::log(q));
    };
    /// Combine self terms for nested projections that share one endpoint.
    const auto three = [&](double gap) {
        return AsiticReal(0.5L) * ((rounded_self(alen) + rounded_self(blen)) - self(gap));
    };
    AsiticReal value = 0;
    switch (kind) {
    case 0:
    case 4: {
        const AsiticReal raw_gap = kind == 0 ? blo - ahi : static_cast<AsiticReal>(alo) - bhi;
        const double gap = binary64(raw_gap);
        if (ysep < eps && raw_gap < eps)
            value = adjacent();
        else if (ysep < eps)
            value = collinear(gap);
        else if (gap >= eps) {
            const AsiticReal s0 = rounded_self((alen + blen) + gap);
            const AsiticReal s1 = rounded_self(gap);
            const AsiticReal s2 = rounded_self(alen + gap);
            const AsiticReal s3 = self(static_cast<AsiticReal>(blen) + gap);
            value = kind == 0 ? ((s0 + s1) - (s2 + binary64(s3))) * AsiticReal(0.5L)
                              : (((s0 + s1) - s2) - s3) * AsiticReal(0.5L);
        } else
            value =
                AsiticReal(0.5L) * ((rounded_self(alen + blen) - rounded_self(alen)) - self(blen));
        break;
    }
    case 2:
    case 7: {
        const AsiticReal raw_overlap =
            kind == 2 ? static_cast<AsiticReal>(ahi) - blo : static_cast<AsiticReal>(bhi) - alo;
        const double overlap = binary64(raw_overlap);
        if (raw_overlap < eps && ysep < eps)
            value = adjacent();
        else if (overlap >= eps) {
            if (ysep < eps && (kind == 2 || sep < eps))
                return -1;
            value = (((rounded_self((alen + blen) - overlap) + rounded_self(overlap)) -
                      rounded_self(alen - overlap)) -
                     self(static_cast<AsiticReal>(blen) - overlap)) *
                    AsiticReal(0.5L);
        } else
            value =
                AsiticReal(0.5L) * ((rounded_self(alen + blen) - rounded_self(alen)) - self(blen));
        break;
    }
    case 1:
    case 8: {
        const AsiticReal raw_left = kind == 1 ? blo - alo : static_cast<AsiticReal>(alo) - blo;
        const AsiticReal raw_right =
            kind == 1 ? static_cast<AsiticReal>(ahi) - bhi : static_cast<AsiticReal>(bhi) - ahi;
        const double left = binary64(raw_left), right = binary64(raw_right);
        if (raw_left < eps && raw_right < eps)
            value = self(kind == 1 ? alen : blen);
        else if (left >= eps && right >= eps) {
            const AsiticReal inside = kind == 1 ? static_cast<AsiticReal>(blen) : alen;
            value = (((rounded_self(inside + left) + rounded_self(inside + right)) -
                      rounded_self(left)) -
                     self(right)) *
                    AsiticReal(0.5L);
        } else
            value = three(left >= eps ? left : right);
        break;
    }
    case 3:
    case 5:
    case 6:
        return -1;
    }
    *out = binary64(value);
    return 0;
}
} // namespace asitic
