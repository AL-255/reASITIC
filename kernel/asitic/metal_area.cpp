#include "extended_real.hpp"
#include "asitic/geometry_reporting.hpp"

namespace asitic {
namespace {
/// Load the trace width and compute its three-dimensional length.
void segment_length_width(const ConductorSegment& s, AsiticReal& length, AsiticReal& width) {
#ifdef __EMSCRIPTEN__
    const AsiticReal dx = static_cast<AsiticReal>(s.endpoints[3]) - s.endpoints[0],
                     dy = static_cast<AsiticReal>(s.endpoints[4]) - s.endpoints[1],
                     dz = static_cast<AsiticReal>(s.endpoints[5]) - s.endpoints[2];
    length = x87::sqrt((dx * dx + dy * dy) + dz * dz);
    width = s.width;
#else
    asm volatile("fldl 24(%2); fsubl 0(%2); fldl 32(%2); fsubl 8(%2); fxch %%st(1); fmul "
                 "%%st(0),%%st; fxch %%st(1); fmul %%st(0),%%st; faddp; fldl 40(%2); fsubl 16(%2); "
                 "fmul %%st(0),%%st; faddp; fldl 204(%2); fxch %%st(1); fsqrt; fstpt %0; fstpt %1"
                 : "=m"(length), "=m"(width)
                 : "r"(&s)
                 : "st", "st(1)", "st(2)");
#endif
}

/// Accumulate area using extended addition.
AsiticReal add(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a + b;
#else
    asm volatile("fadd %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}

/// Multiply segment dimensions at extended precision.
AsiticReal multiply(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a * b;
#else
    asm volatile("fmul %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}
} // namespace

/// Sum length times width over segments longer than the geometric tolerance.
AsiticReal geometry_metal_area(const GeometryShape& shape) {
    AsiticReal area = 0;
    for (const auto* segment = shape.filaments.first; segment;
         segment = reinterpret_cast<const ConductorSegment*>(segment->next_address)) {
        AsiticReal length, width;
        segment_length_width(*segment, length, width);
        if (length > AsiticReal(0x1.b7cdfd9d7bdbbp-34L))
            area = add(multiply(length, width), area);
    }
    return area;
}
} // namespace asitic
