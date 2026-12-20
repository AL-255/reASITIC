#include "extended_real.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
// 0x0804cb90, decoded against the instructions, not just exported C.
// The compiler used one binary64 stack slot as a running accumulator.
// These stores and the order of additions are part of the algorithm's ABI.
/// Evaluate the self-inductance of a straight conductor with a rectangular cross section.
AsiticReal rectangular_self_inductance(double width, double height, double length) {
    using x87::binary64;
    using x87::log;
    using x87::sqrt;
    const AsiticReal a = static_cast<AsiticReal>(width) / height;
    const AsiticReal b = static_cast<AsiticReal>(length) / height;
    const AsiticReal a2 = a * a;
    const double a3 = binary64(a2 * a);
    const double ab = binary64(a * b);
    const AsiticReal b2 = b * b;
    const double bd = binary64(b);
    const double ra = binary64(sqrt(a2 + AsiticReal(1.0L)));
    const double rb = binary64(sqrt(b2 + AsiticReal(1.0L)));
    const double rab = binary64(sqrt(a2 + b2));
    const AsiticReal r = sqrt((b2 + AsiticReal(1.0L)) + a2);
    const double lab = binary64(log((r + AsiticReal(1.0L)) / rab));
    const double la = binary64(log((bd + r) / ra));
    const double lb = binary64(log((a + r) / rb));
    const AsiticReal a60 = a * AsiticReal(60.0L);
    const double a60d = binary64(a60);

    const double n13 =
        binary64((log((static_cast<AsiticReal>(rb) + AsiticReal(1.0L)) / bd) - lab) * b2);
    double acc = binary64(static_cast<AsiticReal>(n13) / (a * AsiticReal(24.0L)));
    const AsiticReal t12 = (log(static_cast<AsiticReal>(bd) + rb) - la) /
                           (static_cast<AsiticReal>(ab) * AsiticReal(24.0L));
    const AsiticReal t14 = ((r - rab) * b2) / a60;
    acc = binary64((t12 + acc) + t14);
    const AsiticReal t11 = ((log((a + rab) / bd) - lb) * b2) / AsiticReal(24.0L);
    acc = binary64(t11 + acc);
    const AsiticReal t10 = (b2 * (static_cast<AsiticReal>(bd) - rb)) / a60d;
    acc = binary64(t10 + acc);
    const AsiticReal t9 = (static_cast<AsiticReal>(rb) - r) / (a * AsiticReal(20.0L));
    const AsiticReal t8 = a * lab * AsiticReal(0.25L);
    acc = binary64((t9 + acc) + t8);
    const AsiticReal atan1 =
        x87::atan2(bd / (a * r), AsiticReal(1.0L)) * a2 / (bd * AsiticReal(6.0L));
    acc = binary64(acc - atan1);
    const AsiticReal t7 = (a * la) / (AsiticReal(4.0L) * bd);
    acc = binary64(t7 + acc);
    const AsiticReal atan2 = (bd * x87::atan2(a / (bd * r), AsiticReal(1.0L))) / AsiticReal(6.0L);
    acc = binary64(acc - atan2);
    const AsiticReal third_angle = x87::atan2(static_cast<AsiticReal>(ab) / r, AsiticReal(1.0L));
    acc = binary64(static_cast<AsiticReal>(lb) * AsiticReal(0.25L) + acc);
    acc = binary64(acc - third_angle / (bd * AsiticReal(6.0L)));
    const AsiticReal t6 = (log(a + ra) - lb) / (b2 * AsiticReal(24.0L));
    acc = binary64(t6 + acc);
    const AsiticReal t5 = (a * (static_cast<AsiticReal>(ra) - r)) / (b2 * AsiticReal(20.0L));
    acc = binary64(t5 + acc);
    const AsiticReal b60 = b2 * AsiticReal(60.0L);
    const AsiticReal t4 = (AsiticReal(1.0L) - rb) / (b60 * a);
    const AsiticReal t15 = (r - ra) / (b2 * a60d);
    acc = binary64((t4 + acc) + t15);
    const AsiticReal t3 = (a * (static_cast<AsiticReal>(rab) - r)) / AsiticReal(20.0L);
    acc = binary64(t3 + acc);
    const AsiticReal t2 = ((log((static_cast<AsiticReal>(ra) + AsiticReal(1.0L)) / a) - lab) * a3) /
                          (b2 * AsiticReal(24.0L));
    acc = binary64(t2 + acc);
    const AsiticReal t1 =
        ((log((static_cast<AsiticReal>(bd) + rab) / a) - la) * a3) / (bd * AsiticReal(24.0L));
    const AsiticReal t16 = (((a - rab) + (r - ra)) * a3) / binary64(b60);
    acc = binary64((t1 + acc) + t16);
    return (AsiticReal(8.0L) * width) * acc;
}
} // namespace asitic
