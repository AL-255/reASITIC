#include "extended_real.hpp"
#include "asitic/analysis_reports.hpp"

namespace asitic {
namespace {
using x87::binary64;

/// Widen a stored binary64 value to extended precision.
AsiticReal load(const double& value) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = value;
#else
    asm volatile("fldl %1" : "=t"(out) : "m"(value));
#endif
    return out;
}

/// Multiply an extended value by a stored binary64 operand.
AsiticReal multiply_memory(AsiticReal left, const double& right) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = left * right;
#else
    asm volatile("fmull %2" : "=t"(out) : "0"(left), "m"(right));
#endif
    return out;
}
} // namespace

/// Set mesh limits in micrometers from the quarter wavelength and top-metal skin depth.
void update_frequency_geometry(double frequency, const TechnologyMetal* metals, int metal_count,
                               double alpha, double beta, FrequencyGeometryLimits& limits,
                               bool print, const AnalysisReportRuntime& r) {
    const AsiticReal f = load(frequency),
                     wavelength = AsiticReal(300000000.L) / (AsiticReal(4.L) * f);
    const auto& metal = metals[metal_count - 1];
    const AsiticReal product = multiply_memory(load(metal.thickness), metal.resistance);
    const AsiticReal depth = x87::sqrt((product * AsiticReal(0x1.0c6f7a0b5ed8dp-20L)) /
                                       (f * AsiticReal(0x1.08ef4a5975084p-18L)));
    const double length = binary64((load(alpha) * wavelength) * AsiticReal(1000000.L)),
                 width = binary64((load(beta) * depth) * AsiticReal(1000000.L));
    limits.max_length = limits.capacitance_max_length = length;
    limits.max_width = limits.max_thickness = limits.capacitance_max_width = width;
    if (print) {
        r.format(r.message, "\nlambda = %5.2lf, delta = %5.2lf",
                 binary64(wavelength * AsiticReal(1000000.L)),
                 binary64(depth * AsiticReal(1000000.L)));
        r.warnings.emit(r.message);
        r.format(r.message, "\nmaxL = %5.2lf, maxT = %5.2lf, maxW = %5.2lf", limits.max_length,
                 limits.max_thickness, limits.max_width);
        r.warnings.emit(r.message);
    }
}
} // namespace asitic
