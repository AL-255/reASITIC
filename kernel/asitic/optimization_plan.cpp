#include "extended_real.hpp"
#include "optimization_plan.hpp"
#include "asitic/optimization_radius.hpp"

namespace reasitic {
namespace {
/// Widen a sweep coordinate before applying range increments.
AsiticReal load(const double& v) {
    return static_cast<AsiticReal>(v);
}

/// Store a rounded numeric candidate parameter at a byte offset.
void number(asitic::GeometryShape& s, unsigned o, AsiticReal v) {
    *reinterpret_cast<double*>(s.filaments.prefix + o) = asitic::x87::binary64(v);
}

/// Copy a four-byte parameter into the candidate shape record.
void word(asitic::GeometryShape& s, unsigned o, int v) {
    __builtin_memcpy(s.filaments.prefix + o, &v, 4);
}
} // namespace

using namespace asitic;

/// Visit single-metal spiral candidates until the grid ends or the sink stops.
bool enumerate_spiral_grid(const OptimizationSweepState& p, double chip_x, double chip_y,
                           GridCandidateSink emit, void* user) {
    GeometryShape args{};
    __builtin_memcpy(args.filaments.prefix, p.shape_name, 80);
    const int kind = p.sides == 4 ? 0 : 1;
    word(args, 0x50, kind);
    word(args, 0x64, p.sides);
    word(args, 0x68, p.metal);
    word(args, 0x6c, p.exit_metal);
    number(args, 0xa0, AsiticReal(0.L));
    args.attributes = 0;
    unsigned steps = 0;
    int iterations = 0;
    const double turn_step = x87::binary64(AsiticReal(1.L) / p.sides);
    for (AsiticReal next_length = load(p.area_min); next_length <= p.area_max;) {
        if (++steps > 100000)
            return false;
        const double length = x87::binary64(next_length);
        number(args, 0x70, length);
        number(args, 0x78, length);
        number(args, 0x80, length);
        number(args, 0x54,
               load(chip_x) * AsiticReal(0.5L) -
                   (kind ? AsiticReal(0.L) : load(length) * AsiticReal(0.5L)));
        number(args, 0x5c,
               load(chip_y) * AsiticReal(0.5L) -
                   (kind ? AsiticReal(0.L) : load(length) * AsiticReal(0.5L)));
        for (AsiticReal next_spacing = load(p.spacing_min); next_spacing <= p.spacing_max;) {
            if (++steps > 100000)
                return false;
            const double spacing = x87::binary64(next_spacing);
            number(args, 0x90, spacing);
            for (AsiticReal width = load(p.width_min);
                 width <= p.width_max && !(width + width + spacing > length);
                 width += p.width_increment) {
                if (++steps > 100000)
                    return false;
                number(args, 0x88, width);
                const double limit = x87::binary64(
                    maximum_spiral_turns(length, x87::binary64(width), spacing, p.sides, kind));
                for (AsiticReal turns = AsiticReal(1.L); turns <= limit; turns += turn_step) {
                    if (++steps > 100000)
                        return false;
                    ++iterations;
                    number(args, 0x98, turns);
                    if (!emit(args, static_cast<unsigned>(iterations - 1), user))
                        return false;
                }
            }
            next_spacing = load(spacing) + p.spacing_increment;
        }
        next_length = load(length) + p.area_increment;
    }
    return true;
}

/// Visit multimetal spiral candidates until the grid ends or the sink stops.
bool enumerate_multimetal_grid(const OptimizationSweepState& p, double chip_x, double chip_y,
                               GridCandidateSink emit, void* user) {
    GeometryShape args{};
    __builtin_memcpy(args.filaments.prefix, p.shape_name, 80);
    const int kind = p.sides == 4 ? 18 : 20;
    word(args, 0x50, kind);
    word(args, 0x64, p.sides);
    word(args, 0x68, p.metal);
    word(args, 0x6c, p.exit_metal);
    number(args, 0xa0, AsiticReal(0.L));
    args.attributes = 0;
    unsigned steps = 0;
    int iterations = 0;
    const double turn_step = x87::binary64(AsiticReal(1.L) / p.sides);
    for (AsiticReal next_length = load(p.area_min); next_length <= p.area_max;) {
        if (++steps > 100000)
            return false;
        const double length = x87::binary64(next_length);
        number(args, 0x70, length);
        number(args, 0x78, length);
        number(args, 0x80, length);
        number(args, 0x54,
               load(chip_x) * AsiticReal(0.5L) -
                   (kind == 18 ? load(length) * AsiticReal(0.5L) : AsiticReal(0.L)));
        number(args, 0x5c,
               load(chip_y) * AsiticReal(0.5L) -
                   (kind == 18 ? load(length) * AsiticReal(0.5L) : AsiticReal(0.L)));
        for (AsiticReal next_spacing = load(p.spacing_min); next_spacing <= p.spacing_max;) {
            if (++steps > 100000)
                return false;
            const double spacing = x87::binary64(next_spacing);
            number(args, 0x90, spacing);
            for (AsiticReal width = load(p.width_min);
                 width <= p.width_max && !(width + width + spacing > length);
                 width += p.width_increment) {
                if (++steps > 100000)
                    return false;
                number(args, 0x88, width);
                const double limit = x87::binary64(
                    maximum_spiral_turns(length, x87::binary64(width), spacing, p.sides, kind));
                for (AsiticReal turns = AsiticReal(1.L); turns <= limit; turns += turn_step) {
                    if (++steps > 100000)
                        return false;
                    ++iterations;
                    number(args, 0x98, turns);
                    if (!emit(args, static_cast<unsigned>(iterations - 1), user))
                        return false;
                }
            }
            next_spacing = load(spacing) + p.spacing_increment;
        }
        next_length = load(length) + p.area_increment;
    }
    return true;
}

/// Check the inductance bounds in nH and µH and the minimum quality factor.
bool accept_spiral_grid(double inductance, double quality, double minimum, double maximum,
                        double minimum_quality) {
    return load(inductance) / AsiticReal(0x1.12e0be826d695p-30L) >= minimum &&
           load(inductance) / AsiticReal(0x1.0c6f7a0b5ed8dp-20L) <= maximum &&
           load(quality) >= minimum_quality;
}
} // namespace reasitic
