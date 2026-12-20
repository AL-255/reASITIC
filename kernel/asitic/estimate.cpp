#include "extended_real.hpp"
#include "asitic/analysis_commands.hpp"
#include "asitic/numerics.hpp"

namespace asitic {

namespace {
/// Widen a stored binary64 value to extended precision.
AsiticReal ac_ind_load(const double& value) {
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = value;
#else
    asm volatile("fldl %1" : "=t"(result) : "m"(value));
#endif
    return result;
}

/// Subtract two stored doubles in extended precision.
AsiticReal ac_ind_subtract(const double& first, const double& second) {
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = static_cast<AsiticReal>(first) - second;
#else
    asm volatile("fldl %1; fsubl %2" : "=t"(result) : "m"(first), "m"(second));
#endif
    return result;
}

/// Multiply an extended value by a stored binary64 operand.
AsiticReal ac_ind_multiply(AsiticReal first, const double& second) {
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = first * second;
#else
    asm volatile("fmull %2" : "=t"(result) : "0"(first), "m"(second));
#endif
    return result;
}

/// Add a stored double to an extended accumulator.
AsiticReal ac_ind_add(AsiticReal first, const double& second) {
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = first + second;
#else
    asm volatile("faddl %2" : "=t"(result) : "0"(first), "m"(second));
#endif
    return result;
}

/// Follow the stored link to the next main conductor segment.
const ConductorSegment* ac_ind_next(const ConductorSegment* p) {
    return reinterpret_cast<const ConductorSegment*>(p->next_address);
}

/// Apply or remove the shape origin before evaluating mutual terms.
void ac_ind_translate(ConductorSegment& segment, const ShapeFilamentList& shape, bool subtract) {
    const auto* origin = reinterpret_cast<const double*>(shape.prefix + 0x54);
    const unsigned indexes[] = {0, 1, 3, 4};
    for (unsigned index : indexes) {
        AsiticReal result;
        if (subtract)
#ifdef __EMSCRIPTEN__
            result = static_cast<AsiticReal>(segment.endpoints[index]) - origin[index % 3];
#else
            asm volatile("fldl %1; fsubl %2"
                         : "=t"(result)
                         : "m"(segment.endpoints[index]), "m"(origin[index % 3]));
#endif
        else
#ifdef __EMSCRIPTEN__
            result = static_cast<AsiticReal>(segment.endpoints[index]) + origin[index % 3];
#else
            asm volatile("fldl %1; faddl %2"
                         : "=t"(result)
                         : "m"(segment.endpoints[index]), "m"(origin[index % 3]));
#endif
        segment.endpoints[index] = x87::binary64(result);
    }
}

/// Evaluate one pair of conductors and forward any diagnostic to the caller.
int ac_ind_mutual(const ConductorSegment& first, const ConductorSegment& second, double& mutual,
                  WarningSink warnings) {
    const char* message = nullptr;
    const int result = segment_mutual(first.endpoints, second.endpoints, &mutual, &message);
    if (message)
        warnings.emit(message);
    return result;
}
} // namespace

/// Sum conductor self terms and twice each distinct pair contribution.
AsiticReal shape_inductance_estimate(const ShapeFilamentList& shape,
                                     const ResistanceTechnology& technology, WarningSink warnings) {
    const AsiticReal scale = AsiticReal(0x1.a36e2eb1c432dp-14L),
                     epsilon = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    AsiticReal self = 0, mutual = 0;
    double pair = 0;
    for (auto* segment = shape.first; segment; segment = ac_ind_next(segment)) {
        AsiticReal length, width, thickness;
        if (segment->metal < technology.metal_count) {
            const AsiticReal dx = ac_ind_subtract(segment->endpoints[3], segment->endpoints[0]),
                             dy = ac_ind_subtract(segment->endpoints[4], segment->endpoints[1]),
                             dz = ac_ind_subtract(segment->endpoints[5], segment->endpoints[2]);
            length = x87::sqrt((dx * dx + dy * dy) + dz * dz) * scale;
            width = ac_ind_load(segment->width) * scale;
            thickness = ac_ind_load(technology.metals[segment->metal].thickness) * scale;
        } else {
            length =
                x87::abs(ac_ind_subtract(segment->endpoints[5], segment->endpoints[2])) * scale;
            const auto* via = reinterpret_cast<const unsigned char*>(
                technology.vias + segment->metal - technology.metal_count);
            width = ac_ind_multiply(scale * segment->width_count,
                                    *reinterpret_cast<const double*>(via + 0xa0));
            thickness = ac_ind_multiply(scale * segment->thickness_count,
                                        *reinterpret_cast<const double*>(via + 0xa8));
        }
        if (length > epsilon) {
            const AsiticReal twice = length + length, sum = width + thickness;
            const AsiticReal logarithm = x87::log(twice / sum) + AsiticReal(0x1.004039abf3387p-1L);
            const AsiticReal term = twice * ((sum / (AsiticReal(3.L) * length)) + logarithm);
            self = term + self;
        }
    }
    for (auto* first = shape.first; first; first = ac_ind_next(first))
        if (first->metal < technology.metal_count)
            for (auto* second = ac_ind_next(first); second; second = ac_ind_next(second))
                if (second->metal < technology.metal_count) {
                    if (ac_ind_mutual(*first, *second, pair, warnings) == -1) {
                        warnings.emit("101:  Encountered Errors");
                        return 0;
                    }
                    mutual = ac_ind_add(mutual, pair);
                }
    return (mutual + mutual) + self;
}

/// Return the normalized coupling coefficient and write the mutual inductance.
AsiticReal shape_coupling_estimate(const ShapeFilamentList& first, const ShapeFilamentList& second,
                                   double& mutual, const ResistanceTechnology& technology,
                                   WarningSink warnings) {
    const double l1 = x87::binary64(shape_inductance_estimate(first, technology, warnings)),
                 l2 = x87::binary64(shape_inductance_estimate(second, technology, warnings));
    double sum = 0, pair = 0;
    for (auto* a = first.first; a; a = ac_ind_next(a))
        if (a->metal < technology.metal_count)
            for (auto* b = second.first; b; b = ac_ind_next(b))
                if (b->metal < technology.metal_count) {
                    ac_ind_translate(*const_cast<ConductorSegment*>(a), first, false);
                    ac_ind_translate(*const_cast<ConductorSegment*>(b), second, false);
                    if (ac_ind_mutual(*a, *b, pair, warnings) == -1) {
                        warnings.emit("102:  Encountered Errors");
                        return 0;
                    }
                    sum = x87::binary64(ac_ind_add(ac_ind_load(sum), pair));
                    ac_ind_translate(*const_cast<ConductorSegment*>(a), first, true);
                    ac_ind_translate(*const_cast<ConductorSegment*>(b), second, true);
                }
                // Native writes the output with an x87 load/store before threshold tests.
#ifdef __EMSCRIPTEN__
    mutual = sum;
#else
    asm volatile("fldl %1; fstpl %0" : "=m"(mutual) : "m"(sum) : "st", "memory");
#endif
    const AsiticReal epsilon = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    if (!(epsilon < l1) || !(epsilon < l2))
        return 0;
    const AsiticReal denominator = x87::sqrt(ac_ind_multiply(ac_ind_load(l1), l2));
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = static_cast<AsiticReal>(sum) / denominator;
#else
    asm volatile("fdivrl %2" : "=t"(result) : "0"(denominator), "m"(sum));
#endif
    return result;
}
} // namespace asitic
