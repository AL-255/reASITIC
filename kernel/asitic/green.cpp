#include "extended_real.hpp"
#include "numerical_policy.hpp"
#include "portable_green.hpp"
#include "asitic/green.hpp"
#include "asitic/legacy_complex.hpp"

namespace asitic {
namespace {
using x87::binary64;
constexpr double factor = 0x1.08ef67ae4dd49p-17;
} // namespace

/// Compute the complex propagation constant for one substrate layer at wave number k.
ComplexValue green_propagation_constant(double k, double frequency, double layer) {
    return legacy::square_root({binary64((AsiticReal)k * k + AsiticReal(0.0L)),
                                binary64((AsiticReal)factor * layer * frequency)});
}

/// Form complex tanh from the ratio of the legacy sinh and cosh results.
ComplexValue green_complex_tanh(ComplexValue z) {
    const auto c = legacy::cosh(z), s = legacy::sinh(z);
    return legacy::divide(s, c);
}

/// Return the imaginary part of the single-layer reflection coefficient.
AsiticReal green_reflection_imag(double k, double frequency, double layer1) {
    const auto g = green_propagation_constant(k, frequency, layer1);
    const ComplexValue a{binary64((AsiticReal)k - g.real), -g.imag},
        b{binary64((AsiticReal)g.real + k), g.imag};
    return legacy::divide(a, b).imag;
}

/// Evaluate the imaginary two-layer reflection term before oscillation and decay.
AsiticReal green_oscillating_integrand(double k, double frequency, const GreenLayers& layers) {
    const auto a = green_propagation_constant(k, frequency, layers.layer1),
               b = green_propagation_constant(k, frequency, layers.layer2);
    const AsiticReal ar = a.real, ai = a.imag;
    const double sr = binary64(ar * ar - ai * ai), si = binary64((ar * ai) + (ar * ai));
    const auto t = green_complex_tanh(
        {binary64((AsiticReal)layers.depth * ar), binary64((AsiticReal)layers.depth * ai)});
    const AsiticReal difference = (AsiticReal)k - b.real, negative_imag = -((AsiticReal)b.imag);
    // 0x0809395d rounds the real base; the imaginary base remains live in
    // an x87 register through 0x08093a2f despite an intervening FST QWORD.
    const AsiticReal base_i = ar * negative_imag + ai * difference;
    const double base_r = binary64(ar * difference - ai * negative_imag),
                 kr = binary64((AsiticReal)k * b.real), ki = binary64((AsiticReal)k * b.imag);
    const AsiticReal nr = -(AsiticReal)sr + kr, ni = -(AsiticReal)si + ki;
    const ComplexValue numerator{binary64((nr * t.real - ni * t.imag) + base_r),
                                 binary64(base_i + (ni * t.real + nr * t.imag))};
    const AsiticReal sum = (AsiticReal)k + b.real, dr = (AsiticReal)sr + kr,
                     di = (AsiticReal)si + ki;
    const ComplexValue denominator{
        binary64((ar * sum - ai * b.imag) + (dr * t.real - di * t.imag)),
        binary64((sum * ai + ar * b.imag) + (di * t.real + dr * t.imag))};
    return legacy::divide(numerator, denominator).imag;
}

/// Compute the propagation contribution from frequency and the two layer coefficients.
AsiticReal green_propagation_integrand(double frequency, const GreenLayers& layers) {
    const double omega = binary64((AsiticReal)0x1.515370f99f6cbp-20 *
                                  binary64((AsiticReal)0x1.921fb54442d18p+2 * frequency));
    const auto a = legacy::square_root(
                   {binary64(((AsiticReal)layers.layer1 * AsiticReal(0.0L)) * omega),
                    binary64((AsiticReal)layers.layer1 * omega)}),
               b = legacy::square_root(
                   {binary64(((AsiticReal)layers.layer2 * AsiticReal(0.0L)) * omega),
                    binary64((AsiticReal)layers.layer2 * omega)});
    const AsiticReal twice_depth = (AsiticReal)layers.depth + layers.depth;
    const auto e = legacy::exp({binary64(twice_depth * a.real), binary64(twice_depth * a.imag)}),
               f = legacy::exp({binary64(twice_depth * b.real), binary64(twice_depth * b.imag)});
    const double plus = binary64((AsiticReal)e.real + AsiticReal(1.0L));
    // The sum is reloaded from a binary64 spill, while the difference and
    // subsequent complex products stay extended until the final division.
    const AsiticReal minus = (AsiticReal)e.real - AsiticReal(1.0L),
                     twice_plus = (AsiticReal)plus + plus, twice_ei = (AsiticReal)e.imag + e.imag,
                     twice_fr = (AsiticReal)f.real + f.real, twice_fi = (AsiticReal)f.imag + f.imag;
    const double base_r = binary64(twice_plus * a.real - twice_ei * a.imag);
    const AsiticReal base_i = twice_plus * a.imag + twice_ei * a.real,
                     ur = twice_fr * minus - twice_fi * e.imag,
                     ui = twice_fr * e.imag + twice_fi * minus;
    const ComplexValue numerator{binary64((ur * b.real - ui * b.imag) + base_r),
                                 binary64(base_i + (ur * b.imag + ui * b.real))};
    const AsiticReal ir = (minus * AsiticReal(0.0L) - (AsiticReal)e.imag * AsiticReal(1.0L)) *
                          layers.layer1,
                     ii = (AsiticReal(0.0L) * e.imag + minus * AsiticReal(1.0L)) * layers.layer1,
                     vr = (AsiticReal)f.real * plus - (AsiticReal)f.imag * e.imag,
                     vi = (AsiticReal)f.real * e.imag + (AsiticReal)f.imag * plus,
                     wr = vr * a.real - vi * a.imag, wi = vr * a.imag + vi * a.real;
    const ComplexValue denominator{binary64(ir * omega + (wr * b.real - wi * b.imag)),
                                   binary64(ii * omega + (wr * b.imag + wi * b.real))};
    return legacy::divide(numerator, denominator).imag;
}

/// Weight the two-layer term by cosine and height attenuation, then divide by k.
AsiticReal green_oscillating_kernel(double k, double frequency, const GreenLayers& layers,
                                    double height, double separation) {
#if defined(__EMSCRIPTEN__) || defined(REASITIC_PORTABLE_GREEN)
    if (!reasitic::reference_numerics())
        return reasitic::portable_green_oscillating_kernel(
            k, frequency, layers.layer1, layers.layer2, layers.depth, height, separation);
#endif
    const AsiticReal kh = (AsiticReal)k * height;
    if (kh >= x87::log(AsiticReal(0x1.fffffep127L)))
        return AsiticReal(0.0L);
    const double integrand = binary64(green_oscillating_integrand(k, frequency, layers)),
                 decay = binary64(x87::exp(-kh));
    return ((x87::cos((AsiticReal)k * separation) * integrand) * decay) / k;
}

/// Evaluate exponential height attenuation with the legacy large-argument cutoff.
AsiticReal green_reflection_kernel(double k, double height) {
#if defined(__EMSCRIPTEN__) || defined(REASITIC_PORTABLE_GREEN)
    if (!reasitic::reference_numerics())
        return reasitic::portable_green_reflection_kernel(k, height);
#endif
    const AsiticReal kh = (AsiticReal)k * height;
    if (kh >= x87::log(AsiticReal(0x1.fffffep127L)))
        return AsiticReal(0.0L);
    return x87::exp(-kh);
}
} // namespace asitic
