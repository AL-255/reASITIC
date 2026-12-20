#include "extended_real.hpp"
#include "asitic/legacy_complex.hpp"

namespace asitic::legacy {
namespace {
using x87::binary64;

/// Store one component of a scalar complex quotient with a single binary64 rounding.
void scalar_divide_store(double& out, AsiticReal value) {
    // The scalar complex-division operator stores directly into its result.
    // Reloading the rounded double first adds DE for subnormal outputs.
#ifdef __EMSCRIPTEN__
    out = x87::binary64(value);
#else
    asm volatile("fstpl %0" : "=m"(out) : "t"(value) : "st");
#endif
}

/// Compute real sinh with a base-two exponential reduction and restore the sign.
AsiticReal sinh_real(AsiticReal x) {
    const AsiticReal a = x87::abs(x), exponent = a * x87::log2e(), integer = x87::round(exponent);
    const AsiticReal part = x87::scale(x87::pow2m1(exponent - integer), integer);
    const AsiticReal whole = x87::scale(AsiticReal(1.0L), integer);
    const AsiticReal q = (whole - AsiticReal(1.0L)) + part;
    const AsiticReal value = (q + q / (q + AsiticReal(1.0L))) * AsiticReal(0.5L),
                     sign = x < 0 ? -AsiticReal(1.0L) : AsiticReal(1.0L);
    // FMUL preserves the sign of an indefinite NaN. A compiler-generated
    // conditional FCHS would flip it when the input is negative and enormous.
    AsiticReal result;
#ifdef __EMSCRIPTEN__
    result = value * sign;
#else
    asm("fmulp" : "=t"(result) : "0"(value), "u"(sign) : "st(1)");
#endif
    return result;
}

/// Evaluate real cosh from an exponential and its reciprocal.
AsiticReal cosh_real(AsiticReal x) {
    const AsiticReal e = x87::exp(x);
    return (e + AsiticReal(1.0L) / e) * AsiticReal(0.5L);
}
} // namespace

/// Compute the complex square root with a branch selected by the real component.
ComplexValue square_root(const ComplexValue& z) {
    const AsiticReal real = z.real, imag = z.imag;
    const double m = binary64(x87::sqrt(real * real + imag * imag));
    if (m == 0)
        return {0, 0};
    if (real > 0) {
        const AsiticReal t = x87::sqrt(((AsiticReal)m + real) * AsiticReal(0.5L));
        return {binary64(t), binary64((imag / t) * AsiticReal(0.5L))};
    }
    AsiticReal t = x87::sqrt(((AsiticReal)m - real) * AsiticReal(0.5L));
    if (imag < 0)
        t = -t;
    return {binary64((imag / t) * AsiticReal(0.5L)), binary64(t)};
}

/// Divide two complex values using the larger denominator component for scaling.
ComplexValue divide(const ComplexValue& a, const ComplexValue& b) {
    const AsiticReal c = b.real, d = b.imag;
    if (x87::abs(d) >= x87::abs(c)) {
        const AsiticReal r = c / d, denom = r * r * d + d;
        return {binary64(((AsiticReal)a.real * r + a.imag) / denom),
                binary64(((AsiticReal)a.imag * r - a.real) / denom)};
    }
    const AsiticReal r = d / c, denom = r * r * c + c;
    return {binary64(((AsiticReal)a.imag * r + a.real) / denom),
            binary64(((AsiticReal)a.imag - (AsiticReal)a.real * r) / denom)};
}

/// Divide a real numerator by a complex value with direct component stores.
ComplexValue divide(double numerator, const ComplexValue& b) {
    const AsiticReal c = b.real, d = b.imag, n = numerator;
    ComplexValue result;
    if (x87::abs(c) <= x87::abs(d)) {
        const AsiticReal ratio = c / d, denominator = (ratio * ratio) * d + d;
        scalar_divide_store(result.real, (n * ratio) / denominator);
        scalar_divide_store(result.imag, -n / denominator);
    } else {
        const AsiticReal ratio = d / c, denominator = (ratio * ratio) * c + c;
        scalar_divide_store(result.real, n / denominator);
        scalar_divide_store(result.imag, (-n * ratio) / denominator);
    }
    return result;
}

/// Compute the complex exponential from a rounded magnitude and phase.
ComplexValue exp(const ComplexValue& z) {
    const double e = binary64(x87::exp(z.real));
    return {binary64((AsiticReal)e * x87::cos(z.imag)), binary64((AsiticReal)e * x87::sin(z.imag))};
}

/// Combine real hyperbolic and circular functions to evaluate complex sinh.
ComplexValue sinh(const ComplexValue& z) {
    const double s = binary64(sinh_real(z.real)), c = binary64(cosh_real(z.real));
    return {binary64((AsiticReal)s * x87::cos(z.imag)), binary64((AsiticReal)c * x87::sin(z.imag))};
}

/// Combine real hyperbolic and circular functions to evaluate complex cosh.
ComplexValue cosh(const ComplexValue& z) {
    const double c = binary64(cosh_real(z.real)), s = binary64(sinh_real(z.real));
    return {binary64((AsiticReal)c * x87::cos(z.imag)), binary64((AsiticReal)s * x87::sin(z.imag))};
}
} // namespace asitic::legacy
