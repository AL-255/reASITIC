#pragma once
#include "soft_real.hpp"
extern "C" long double ldexpl(long double, int);

namespace asitic::x87 {
/// Round the reduced sine result to binary80.
SoftReal sin(SoftReal);

/// Round the reduced cosine result to binary80.
SoftReal cos(SoftReal);

/// Resolve the quadrant of the angle from the signed coordinates.
SoftReal atan2(SoftReal, SoftReal);

/// Evaluate the natural logarithm with x87-compatible special cases.
SoftReal log(SoftReal);

/// Evaluate the natural logarithm of one plus the input near zero.
SoftReal log1p(SoftReal);

/// Return the base-two logarithm rounded to binary80.
SoftReal log2(SoftReal);

/// Compute log base two of one plus the input with guard precision.
SoftReal log2p1(SoftReal);

/// Evaluate two raised to the input minus one for the x87 F2XM1 path.
SoftReal pow2m1(SoftReal);

/// Evaluate tangent after reducing the argument by quadrant.
SoftReal tan(SoftReal);

/// Decode a binary32 bit pattern and widen it to extended precision.
inline SoftReal load_float_word(unsigned word) {
    float value;
    __builtin_memcpy(&value, &word, 4);
    return SoftReal(value);
}

/// Return x87 comparison flags including the unordered case.
inline unsigned comparison(SoftReal a, SoftReal b) {
    return a != a || b != b ? 0x45 : a < b ? 1 : a == b ? 0x40 : 0;
}

/// Round to the nearest integer with ties to even.
inline SoftReal round(SoftReal x) {
    return SoftReal(extF80_roundToInt(x.value, softfloat_round_near_even, false));
}

/// Round toward negative infinity in extended precision.
inline SoftReal floor(SoftReal x) {
    return SoftReal(extF80_roundToInt(x.value, softfloat_round_min, false));
}

/// Round toward positive infinity in extended precision.
inline SoftReal ceil(SoftReal x) {
    return SoftReal(extF80_roundToInt(x.value, softfloat_round_max, false));
}

/// Truncate to a signed 32-bit integer.
inline int truncate_int(SoftReal x) {
    return extF80_to_i32(x.value, softfloat_round_minMag, false);
}

/// Truncate to a signed 64-bit integer.
inline long long truncate64(SoftReal x) {
    return static_cast<long long>(x);
}

/// Scale the significand by two raised to the truncated exponent.
inline SoftReal scale(SoftReal x, SoftReal e) {
    const unsigned x_exp = x.value.signExp & 0x7fff, e_exp = e.value.signExp & 0x7fff;
    if (x_exp == 0x7fff && (x.value.signif & 0x7fffffffffffffffULL))
        return x;
    if (e_exp == 0x7fff && (e.value.signif & 0x7fffffffffffffffULL))
        return e;
    const bool x_zero = !x_exp && !x.value.signif, x_inf = x_exp == 0x7fff;
    if (e_exp == 0x7fff) {
        if (e.value.signExp & 0x8000)
            return x_inf ? sqrt(SoftReal(-1.))
                         : SoftReal(extFloat80_t{
                               0, static_cast<unsigned short>(x.value.signExp & 0x8000)});
        return x_zero ? sqrt(SoftReal(-1.))
                      : SoftReal(extFloat80_t{
                            0x8000000000000000ULL,
                            static_cast<unsigned short>(0x7fff | (x.value.signExp & 0x8000))});
    }
    if (x_inf || x_zero)
        return x;
    int n;
    if (e > SoftReal(32768.))
        n = 32768;
    else if (e < SoftReal(-32768.))
        n = -32768;
    else
        n = truncate_int(e);
    while (n != 0) {
        const int step = n > 16383 ? 16383 : (n < -16382 ? -16382 : n);
        const SoftReal factor(
            extFloat80_t{0x8000000000000000ULL, static_cast<unsigned short>(16383 + step)});
        x = SoftReal(extF80_mul(x.value, factor.value));
        n -= step;
    }
    return x;
}
} // namespace asitic::x87

namespace asitic::x87 {
/// Return the binary80 encoding of the x87 log base two of e constant.
inline SoftReal log2e() {
    return SoftReal(extFloat80_t{0xb8aa3b295c17f0bcULL, 0x3fff});
}

/// Evaluate the exponential by splitting the base-two exponent.
inline SoftReal exp(SoftReal x) {
    if ((x.value.signExp & 0x7fff) == 0x7fff) {
        if (x.value.signif & 0x7fffffffffffffffULL)
            return x;
        return (x.value.signExp & 0x8000) ? SoftReal(0.) : x;
    }
    const SoftReal e = x * log2e();
    if (e > SoftReal(16384.))
        return SoftReal(extFloat80_t{0x8000000000000000ULL, 0x7fff});
    if (e < SoftReal(-16500.))
        return SoftReal(0.);
    const SoftReal i = round(e);
    return scale(pow2m1(e - i) + 1, i);
}

/// Compute inverse hyperbolic tangent using a logarithmic reduction.
inline SoftReal atanh(SoftReal x) {
    const SoftReal a = abs(x), u = -(a + a) / (a + 1);
    const SoftReal crossover = SoftReal(0x95f619980c4336f8p-65L);
    const SoftReal logarithm = abs(u) >= crossover ? log(1 + u) : log1p(u);
    return (SoftReal(-.5) * logarithm) * (x >= 0 ? 1 : -1);
}
} // namespace asitic::x87
