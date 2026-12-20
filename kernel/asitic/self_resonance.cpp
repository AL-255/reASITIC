#include "extended_real.hpp"
#include "asitic/analysis_commands.hpp"

namespace asitic {
namespace {
/// Load a search frequency at extended precision.
AsiticReal ac_res_load(const double& value) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = value;
#else
    asm volatile("fldl %1" : "=t"(out) : "m"(value));
#endif
    return out;
}

/// Round a trial frequency to the nearest multiple of the search step.
AsiticReal ac_res_quantize(AsiticReal midpoint, const double& step) {
    const AsiticReal half = AsiticReal(0.5L) * ac_res_load(step);
    AsiticReal reciprocal;
#ifdef __EMSCRIPTEN__
    reciprocal = AsiticReal(1.L) / static_cast<AsiticReal>(step);
#else
    asm volatile("fld1; fdivl %1" : "=t"(reciprocal) : "m"(step));
#endif
    const AsiticReal units = (midpoint + half) * reciprocal;
    AsiticReal rounded;
#ifdef __EMSCRIPTEN__
    rounded = x87::floor(units);
#else
    unsigned short saved, down;
    asm volatile("fnstcw %0" : "=m"(saved));
    down = (saved & ~0x0c00u) | 0x0400u;
    asm volatile("fldcw %2; frndint; fldcw %3" : "=t"(rounded) : "0"(units), "m"(down), "m"(saved));
#endif
    const double spilled = x87::binary64(rounded);
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = static_cast<AsiticReal>(spilled) * step;
#else
    asm volatile("fldl %1; fmull %2" : "=t"(out) : "m"(spilled), "m"(step));
#endif
    return out;
}
} // namespace

/// Search for the input reactance zero crossing using the supplied analysis callbacks.
AsiticReal find_self_resonant_frequency(const GeometryShape& shape, double first, double second,
                                        double step, int differential, int fast,
                                        int ignored_iteration_limit, const GeometryShape& ground,
                                        const SelfResonanceRuntime& r) {
    (void)ignored_iteration_limit;
    AsiticReal low = ac_res_load(first), high = ac_res_load(second);
    if (high < low) {
        const AsiticReal old = low;
        low = high;
        high = old;
    }
    double lower = x87::binary64(low), upper = x87::binary64(high);
    AsiticReal midpoint = (high - low) * AsiticReal(0.5L) + ac_res_load(lower);
    r.analyze(shape, x87::binary64(midpoint), fast, ground, r.user);
    for (int iteration = 0;;) {
        ++iteration;
        const AsiticReal imag = two_port_imaginary_impedance(*r.admittance, differential);
        if (AsiticReal(0.L) < imag)
            lower = x87::binary64(midpoint);
        else
            upper = x87::binary64(midpoint);
        const AsiticReal ghz = AsiticReal(0x1.12e0be826d695p-30L);
        r.progress("\nf1=%5.2lf f2=%5.2lf f_g=%5.2lf Zin.i=%lf",
                   x87::binary64(ac_res_load(lower) * ghz), x87::binary64(ac_res_load(upper) * ghz),
                   x87::binary64(midpoint * ghz), x87::binary64(imag));
        r.flush(r.output);
        AsiticReal next;
        if (x87::abs(imag) < AsiticReal(0x1.47ae147ae147bp-7L))
            next = midpoint;
        else {
            next =
                (ac_res_load(upper) - ac_res_load(lower)) * AsiticReal(0.5L) + ac_res_load(lower);
            if (fast)
                next = ac_res_quantize(next, step);
            if (!(x87::abs(next - midpoint) < ac_res_load(step))) {
                r.analyze(shape, x87::binary64(next), fast, ground, r.user);
                midpoint = next;
                if (iteration < 100)
                    continue;
                r.report.warnings.emit("Could not find self resonant frequency in given range.");
                return -AsiticReal(1.L);
            }
        }
        r.report.format(r.report.message, "Self Resonant Frequency Occurs at %5.2lf (GHz).",
                        x87::binary64(next * ghz));
        r.report.warnings.emit(r.report.message);
        return next;
    }
}
} // namespace asitic
