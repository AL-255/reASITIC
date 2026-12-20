#include "extended_real.hpp"
#include "asitic/optimization_radius.hpp"

namespace asitic {
namespace {
/// Load a stored dimension into extended precision.
AsiticReal loaded(const double& value) {
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = value;
#else
    asm volatile("fldl %1" : "=t"(result) : "m"(value));
#endif
    return result;
}

/// Round down to an integer and store the result as binary64.
double floor_stored(AsiticReal value) {
#ifdef __EMSCRIPTEN__
    return x87::binary64(x87::floor(value));
#else
    unsigned short saved, temporary;
    double result;
    asm volatile("fnstcw %0" : "=m"(saved));
    temporary = (saved & 0xf3ffu) | 0x0400u;
    asm volatile("fldcw %2; frndint; fldcw %3; fstpl %0"
                 : "=m"(result)
                 : "t"(value), "m"(temporary), "m"(saved)
                 : "st");
    return result;
#endif
}
} // namespace

/// Compute the turn limit from the selected geometry and winding pitch.
AsiticReal maximum_spiral_turns(double outer_dimension, double spacing, double width, int sides,
                                int shape_type) {
    // The three initial FLDs are observable for signaling NaNs even when the
    // selector takes the fallback branch and discards every input value.
    const AsiticReal outer = loaded(outer_dimension);
    const AsiticReal gap = loaded(spacing);
    const AsiticReal wire = loaded(width);
    AsiticReal count;
    if (shape_type == 0 || shape_type == 3 || shape_type == 5 || shape_type == 16 ||
        shape_type == 18)
        count = ((outer + wire) / (wire + gap)) * AsiticReal(0.5L);
    else if (shape_type == 1 || shape_type == 17 || shape_type == 20)
        count =
            (outer * x87::cos(AsiticReal(0x1.921fb54442d18p+1L) / static_cast<AsiticReal>(sides))) /
            (gap + wire);
    else
        count = AsiticReal(1e15L);
    const AsiticReal whole = loaded(floor_stored(count));
    const AsiticReal second_whole = loaded(floor_stored(count));
    const AsiticReal product = (count - second_whole) * static_cast<AsiticReal>(sides);
    // Native FST precedes FRNDINT without replacing its extended operand.
    double discarded;
#ifdef __EMSCRIPTEN__
    discarded = x87::binary64(product);
#else
    asm volatile("fstl %0" : "=m"(discarded) : "t"(product));
#endif
    const double fraction = floor_stored(product);
    AsiticReal result = static_cast<AsiticReal>(fraction) / static_cast<AsiticReal>(sides) + whole;
    if (static_cast<unsigned>(shape_type) - 16u < 2u)
        result = loaded(floor_stored(result));
    return result;
}
} // namespace asitic
