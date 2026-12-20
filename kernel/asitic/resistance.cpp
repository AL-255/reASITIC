#include "extended_real.hpp"
#include "asitic/resistance.hpp"

namespace asitic {
namespace {
using x87::binary64;
constexpr double frequency_factor = 0x1.921fb544418ecp+4, unit_scale = 0x1.a36e2eb1c432dp-14;

/// Truncate an extended exponent to a signed 64-bit integer.
long long truncate64(AsiticReal x) {
#ifdef __EMSCRIPTEN__
    return x87::truncate64(x);
#else
    unsigned short saved, temporary;
    long long result;
    asm volatile("fnstcw %0" : "=m"(saved));
    temporary = (saved & 255u) | 0x0c00u;
    asm volatile("fldcw %2; fistpll %0; fldcw %3"
                 : "=m"(result)
                 : "t"(x), "m"(temporary), "m"(saved)
                 : "st");
    return result;
#endif
}

// The emitted powers use a 64-bit integer fast path, otherwise FYL2X followed
// by F2XM1/FSCALE. Their exponents are 1.19, 3, 1.8, or 3+0.01*u*u.
/// Evaluate the real powers used in the conductor resistance model.
double resistance_power(AsiticReal base, AsiticReal exponent) {
    const long long integer = truncate64(exponent);
    if (base == 0 && exponent > 0)
        return 0;
    AsiticReal result;
    if ((AsiticReal)integer == exponent) {
        unsigned long long remaining = static_cast<unsigned long long>(integer);
        result = 1;
        while (remaining) {
            if (remaining & 1u)
                result = base * result;
            remaining >>= 1;
            if (remaining)
                base = base * base;
        }
    } else {
        AsiticReal logarithm;
#ifdef __EMSCRIPTEN__
        logarithm = x87::log2(base);
#else
        asm("fyl2x" : "=t"(logarithm) : "0"(base), "u"(AsiticReal(1.0L)) : "st(1)");
#endif
        const AsiticReal power = exponent * logarithm, whole = x87::round(power);
        result = x87::scale(x87::pow2m1(power - whole) + AsiticReal(1.0L), whole);
    }
    return binary64(result);
}

/// Divide the technology via resistance by the number of parallel cuts.
AsiticReal via_resistance(const ConductorSegment& segment, const ResistanceTechnology& technology) {
    const int count = static_cast<int>(static_cast<unsigned>(segment.width_count) *
                                       static_cast<unsigned>(segment.thickness_count));
    return (AsiticReal)technology.vias[segment.metal - technology.metal_count].resistance / count;
}

/// Compute the high-frequency resistance multiplier from skin and aspect parameters.
AsiticReal high_factor(AsiticReal parameter, AsiticReal aspect) {
    const double aspect64 = binary64(aspect),
                 first = resistance_power(aspect, 0x1.30a3d70a3d70ap+0),
                 cube = resistance_power(parameter, AsiticReal(3.0L)),
                 last = resistance_power((AsiticReal)aspect64 - AsiticReal(1.0L),
                                         0x1.ccccccccccccdp+0);
    const AsiticReal skin = (AsiticReal(0x1.b945b6c3760bfp-2L) * parameter) /
                            (AsiticReal(0x1.4fdf3b645a1cbp-5L) * first + AsiticReal(1.0L)),
                     fraction = (AsiticReal(0x1.496bb98c7e282p+0L) * parameter +
                                 AsiticReal(0x1.1d5cfaacd9e84p+0L)) /
                                (AsiticReal(0x1.4978d4fdf3b64p+0L) * cube +
                                 AsiticReal(0x1.3ac710cb295eap+0L));
    return (skin + fraction) + AsiticReal(0x1.cac083126e979p-9L) * last;
}

/// Follow the next conductor link in the native segment list.
const ConductorSegment* next(const ConductorSegment* segment) {
    return reinterpret_cast<const ConductorSegment*>(segment->next_address);
}
} // namespace

/// Compute the resistance of a via or trace at the requested frequency.
AsiticReal segment_resistance(const ConductorSegment& s, double frequency,
                              const ResistanceTechnology& technology) {
    if (s.metal >= technology.metal_count)
        return via_resistance(s, technology);
    const AsiticReal dx = (AsiticReal)s.endpoints[3] - s.endpoints[0],
                     dy = (AsiticReal)s.endpoints[4] - s.endpoints[1],
                     dz = (AsiticReal)s.endpoints[5] - s.endpoints[2], width = s.width,
                     resistance = technology.metals[s.metal].resistance;
    const double xy = binary64(dx * dx + dy * dy);
    const AsiticReal dc = (x87::sqrt(dz * dz + xy) / width) * resistance;
    if (!(frequency > 0))
        return dc;
    const AsiticReal parameter =
        x87::sqrt((((AsiticReal)frequency * frequency_factor) * width * unit_scale) / resistance);
    if (parameter >= AsiticReal(2.5L))
        return high_factor(parameter, width / technology.metals[s.metal].thickness) * dc;
    const double power = resistance_power(
        parameter, AsiticReal(3.0L) + (AsiticReal(0x1.47ae147ae147bp-7L) * parameter) * parameter);
    return ((AsiticReal)power * AsiticReal(0x1.8fc504816f007p-7L)) * dc + dc;
}

/// Sum the DC resistance of all traces and vias in the winding.
AsiticReal shape_resistance_dc(const ShapeFilamentList& shape,
                               const ResistanceTechnology& technology) {
    AsiticReal result = 0;
    for (auto* s = shape.first; s; s = next(s)) {
        if (s->metal >= technology.metal_count)
            result += via_resistance(*s, technology);
        else {
            const AsiticReal dx = (AsiticReal)s->endpoints[3] - s->endpoints[0],
                             dy = (AsiticReal)s->endpoints[4] - s->endpoints[1],
                             dz = (AsiticReal)s->endpoints[5] - s->endpoints[2];
            result += (x87::sqrt((dz * dz + dy * dy) + dx * dx) / s->width) *
                      technology.metals[s->metal].resistance;
            // The command makes and discards this extra scalar-helper call.
#ifdef __EMSCRIPTEN__
            AsiticReal ignored = segment_resistance(*s, -1, technology);
#else
            volatile AsiticReal ignored = segment_resistance(*s, -1, technology);
#endif
            (void)ignored;
        }
    }
    return result;
}

/// Accumulate the winding resistance including frequency-dependent conductor losses.
AsiticReal shape_resistance_high_frequency(const ShapeFilamentList& shape, double frequency,
                                           const ResistanceTechnology& technology) {
    double result = 0;
    for (auto* s = shape.first; s; s = next(s)) {
        AsiticReal contribution;
        if (s->metal >= technology.metal_count)
            contribution = via_resistance(*s, technology);
        else {
            const AsiticReal width = s->width, sheet = technology.metals[s->metal].resistance,
                             parameter = x87::sqrt(((((AsiticReal)frequency * frequency_factor) *
                                                     AsiticReal(0x1.12e0be826d695p-30L)) *
                                                    width * unit_scale) /
                                                   sheet),
                             dx = (AsiticReal)s->endpoints[3] - s->endpoints[0],
                             dy = (AsiticReal)s->endpoints[4] - s->endpoints[1],
                             dz = (AsiticReal)s->endpoints[5] - s->endpoints[2],
                             dc = (x87::sqrt((dz * dz + dy * dy) + dx * dx) / width) * sheet;
            AsiticReal factor;
            if (parameter >= AsiticReal(2.5L))
                factor = high_factor(parameter, width / technology.metals[s->metal].thickness);
            else {
                const double power = resistance_power(
                    parameter,
                    AsiticReal(3.0L) + (AsiticReal(0x1.47ae147ae147bp-7L) * parameter) * parameter);
                factor = AsiticReal(0x1.8fc504816f007p-7L) * power + AsiticReal(1.0L);
            }
            contribution = factor * dc;
        }
        result = binary64(contribution + (AsiticReal)result);
    }
    return result;
}
} // namespace asitic
