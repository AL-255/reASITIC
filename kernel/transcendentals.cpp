// Guard-precision evaluation of ASITIC's x87 elementary instructions.
// Binary128 work avoids the binary64 fallback in Emscripten's logl/exp2l.
// Final results round to binary80, with FLDLN2 and Intel's internal trig Pi.
// This is tested emulation, not a claim of universal x87 microcode equality.
#include "x87_port.hpp"

namespace {
using Q = float128_t;
using R = SoftReal;
const Q one = {{0, 0x3fff000000000000ULL}}, ln2 = {{0xf35793c7673007e6ULL, 0x3ffe62e42fefa39eULL}};
const Q pi = {{0x8469898cc51701b8ULL, 0x4000921fb54442d1ULL}};
const Q trig_pi = {{0x8469800000000000ULL, 0x4000921fb54442d1ULL}};

/// Reverse the sign bit of a binary128 operand.
Q neg(Q x) {
    x.v[1] ^= 0x8000000000000000ULL;
    return x;
}

/// Subtract at binary128 precision by negating the second operand.
Q sub(Q a, Q b) {
    return f128_add(a, neg(b));
}

/// Convert an integer series coefficient to binary128.
Q integer(int n) {
    return i32_to_f128(n);
}

Q inverse_odd[48], inv_trig_cos[18], inv_trig_sin[18], inv_fact[31];
Q half_pi, quarter_pi, half_trig_pi;
bool planned = false;

/// Precompute reciprocal coefficients and angle reduction constants once.
void plan() {
    if (planned)
        return;
    for (int i = 0; i < 48; ++i)
        inverse_odd[i] = f128_div(one, integer(2 * i + 1));
    for (int i = 1; i <= 17; ++i) {
        inv_trig_cos[i] = f128_div(one, integer((2 * i - 1) * (2 * i)));
        inv_trig_sin[i] = f128_div(one, integer((2 * i) * (2 * i + 1)));
    }
    for (int i = 2; i <= 30; ++i)
        inv_fact[i] = f128_div(one, integer(i));
    half_pi = f128_div(pi, integer(2));
    quarter_pi = f128_div(pi, integer(4));
    half_trig_pi = f128_div(trig_pi, integer(2));
    planned = true;
}

/// Construct the extended invalid-operation result.
R invalid() {
    return asitic::x87::sqrt(R(-1));
}

/// Identify extended NaN encodings.
bool is_nan(R x) {
    return (x.value.signExp & 0x7fff) == 0x7fff && (x.value.signif & 0x7fffffffffffffffULL);
}

/// Round a guard-precision result to binary80.
R retain(Q x) {
    return R(f128_to_extF80(x));
}

/// Widen a binary80 operand to binary128.
Q wide(R x) {
    return extF80_to_f128(x.value);
}

/// Load the x87 natural logarithm of two constant.
Q native_ln2() {
    return extF80_to_f128(extFloat80_t{0xb17217f7d1cf79acULL, 0x3ffe});
}

/// Sum the odd-power series used for logarithmic range reduction.
Q odd_series(Q z) {
    plan();
    const Q square = f128_mul(z, z);
    Q sum = inverse_odd[40];
    for (int i = 39; i >= 0; --i)
        sum = f128_add(inverse_odd[i], f128_mul(square, sum));
    return f128_mul(integer(2), f128_mul(z, sum));
}

/// Separate the binary exponent and evaluate the base-two logarithm of the mantissa.
Q logarithm2_f128(Q value) {
    int exponent = static_cast<int>((value.v[1] >> 48) & 0x7fff);
    int power = exponent - 16383;
    if (!exponent) {
        // Normalize subnormal binary128 into [1, 2).
        const Q scale_up = {{0, static_cast<unsigned long long>(16383 + 128) << 48}};
        value = f128_mul(value, scale_up);
        power = static_cast<int>((value.v[1] >> 48) & 0x7fff) - 16383 - 128;
    }
    value.v[1] = (value.v[1] & 0x0000ffffffffffffULL) | 0x3fff000000000000ULL;
    const Q z = f128_div(sub(value, one), f128_add(value, one));
    return f128_add(integer(power), f128_div(odd_series(z), ln2));
}

/// Normalize an extended input and evaluate its base-two logarithm with guard bits.
Q logarithm2(R input) {
    const int exponent = input.value.signExp & 0x7fff;
    R normalized = input;
    int power = exponent - 16383;
    if (!exponent) {
        power = -16382;
        while (!(normalized.value.signif & 0x8000000000000000ULL)) {
            normalized.value.signif <<= 1;
            --power;
        }
    }
    normalized.value.signExp = 0x3fff;
    const Q m = wide(normalized), z = f128_div(sub(m, one), f128_add(m, one));
    return f128_add(integer(power), f128_div(odd_series(z), ln2));
}

/// Reduce a positive argument and recover its arctangent using angle identities.
Q atan_positive(Q value, bool reciprocal) {
    plan();
    if (reciprocal)
        value = f128_div(one, value);
    const bool shifted = retain(value) > R(0.41421356237309503);
    const Q z = shifted ? f128_div(sub(value, one), f128_add(value, one)) : value;
    const Q square = neg(f128_mul(z, z));
    Q sum = inverse_odd[47];
    for (int i = 46; i >= 0; --i)
        sum = f128_add(inverse_odd[i], f128_mul(square, sum));
    Q result = f128_mul(z, sum);
    if (shifted)
        result = f128_add(quarter_pi, result);
    return reciprocal ? sub(half_pi, result) : result;
}

/// Sum the reduced sine or cosine series.
Q trig_series(Q x, Q square, bool evaluate_cosine) {
    Q term = evaluate_cosine ? one : x, sum = term;
    const Q* inv = evaluate_cosine ? inv_trig_cos : inv_trig_sin;
    for (int i = 1; i <= 17; ++i) {
        term = f128_mul(f128_mul(term, square), inv[i]);
        sum = f128_add(sum, term);
    }
    return sum;
}

/// Reduce the angle and select the series and sign for its quadrant.
Q trig(R input, bool cosine) {
    const int exponent = input.value.signExp & 0x7fff;
    if (exponent == 0x7fff)
        return wide(invalid());
    // FSIN/FCOS leave ST(0) unchanged and set C2 outside their native range.
    if (asitic::x87::abs(input) >= R(0x1p63))
        return wide(input);
    if (!input.value.signif)
        return wide(cosine ? R(1) : input);
    plan();
    const bool negative = input.value.signExp & 0x8000;
    const Q magnitude = wide(asitic::x87::abs(input));
    const R quotient = retain(f128_div(magnitude, half_trig_pi));
    const R rounded(extF80_roundToInt(quotient.value, softfloat_round_near_even, false));
    const long long quadrant = static_cast<long long>(rounded);
    const Q reduced = sub(magnitude, f128_mul(wide(rounded), half_trig_pi));
    const Q x = f128_div(f128_mul(reduced, pi), trig_pi), square = neg(f128_mul(x, x));
    const int quarter = static_cast<int>(quadrant & 3);
    const bool evaluate_cosine = cosine ? !(quarter & 1) : quarter & 1;
    Q sum = trig_series(x, square, evaluate_cosine);
    const bool negate_result =
        cosine ? (quarter == 1 || quarter == 2) : (quarter == 2 || quarter == 3);
    if (negate_result != (!cosine && negative))
        sum = neg(sum);
    return sum;
}
} // namespace

namespace asitic::x87 {
/// Evaluate the natural logarithm with x87-compatible special cases.
SoftReal log(SoftReal input) {
    if (is_nan(input))
        return input;
    if (!input.value.signif)
        return R(extF80_div(R(-1).value, R(0).value));
    if (input.value.signExp & 0x8000)
        return invalid();
    if ((input.value.signExp & 0x7fff) == 0x7fff)
        return input;
    return retain(f128_mul(native_ln2(), logarithm2(input)));
}

/// Compute log base two of one plus the input with guard precision.
SoftReal log2p1(SoftReal input) {
    if (is_nan(input) || !input.value.signif)
        return input;
    if (input <= R(-1))
        return input == R(-1) ? R(extF80_div(R(-1).value, R(0).value)) : invalid();
    if ((input.value.signExp & 0x7fff) == 0x7fff)
        return input;
    // FYL2XP1 with multiplier one. Use the guard series near zero; outside
    // [-0.5, 1] normalize 1+x in binary128 so odd_series always converges.
    const Q x = wide(input);
    if (input < R(-0.5) || input > R(1.0))
        return retain(logarithm2_f128(f128_add(one, x)));
    const Q z = f128_div(x, f128_add(integer(2), x));
    return retain(f128_div(odd_series(z), ln2));
}

/// Return the base-two logarithm rounded to binary80.
SoftReal log2(SoftReal input) {
    if (is_nan(input))
        return input;
    if (!input.value.signif)
        return R(extF80_div(R(-1).value, R(0).value));
    if (input.value.signExp & 0x8000)
        return invalid();
    if ((input.value.signExp & 0x7fff) == 0x7fff)
        return input;
    return retain(logarithm2(input));
}

/// Evaluate the natural logarithm of one plus the input near zero.
SoftReal log1p(SoftReal input) {
    if (is_nan(input) || !input.value.signif)
        return input;
    if (input <= R(-1))
        return input == R(-1) ? R(extF80_div(R(-1).value, R(0).value)) : invalid();
    if ((input.value.signExp & 0x7fff) == 0x7fff)
        return input;
    // FYL2XP1 callers select the native small-argument interval. Keeping 1+x
    // in guard precision is essential near zero; do not first store it in R.
    const Q value = wide(input);
    if (input < R(-0.5) || input > R(1.0))
        return retain(f128_mul(logarithm2_f128(f128_add(one, value)), native_ln2()));
    const Q z = f128_div(value, f128_add(integer(2), value));
    return retain(f128_mul(f128_div(odd_series(z), ln2), native_ln2()));
}

/// Resolve the quadrant of the angle from the signed coordinates.
SoftReal atan2(SoftReal y, SoftReal x) {
    if (is_nan(x) || is_nan(y))
        return invalid();
    plan();
    const R ax = abs(x), ay = abs(y);
    const bool negative_y = y.value.signExp & 0x8000, negative_x = x.value.signExp & 0x8000;
    Q angle;
    if (!ay.value.signif)
        angle = negative_x ? pi : integer(0);
    else if (!ax.value.signif)
        angle = half_pi;
    else if ((ax.value.signExp & 0x7fff) == 0x7fff && (ay.value.signExp & 0x7fff) == 0x7fff) {
        angle = quarter_pi;
        if (negative_x)
            angle = sub(pi, angle);
    } else {
        const bool reciprocal = ay > ax;
        const Q ratio = f128_div(wide(reciprocal ? ax : ay), wide(reciprocal ? ay : ax));
        angle = atan_positive(ratio, false);
        if (reciprocal)
            angle = sub(half_pi, angle);
        if (negative_x)
            angle = sub(pi, angle);
    }
    if (negative_y)
        angle = neg(angle);
    return retain(angle);
}

/// Round the reduced sine result to binary80.
SoftReal sin(SoftReal x) {
    return retain(trig(x, false));
}

/// Round the reduced cosine result to binary80.
SoftReal cos(SoftReal x) {
    return retain(trig(x, true));
}

/// Evaluate tangent after reducing the argument by quadrant.
SoftReal tan(SoftReal input) {
    const int exponent = input.value.signExp & 0x7fff;
    if (exponent == 0x7fff)
        return invalid();
    if (asitic::x87::abs(input) >= R(0x1p63))
        return input;
    if (!input.value.signif)
        return input;
    plan();
    const bool negative = input.value.signExp & 0x8000;
    const Q magnitude = wide(asitic::x87::abs(input));
    const R quotient = retain(f128_div(magnitude, half_trig_pi));
    const R rounded(extF80_roundToInt(quotient.value, softfloat_round_near_even, false));
    const long long quadrant = static_cast<long long>(rounded);
    const Q reduced = sub(magnitude, f128_mul(wide(rounded), half_trig_pi));
    const Q x = f128_div(f128_mul(reduced, pi), trig_pi), square = neg(f128_mul(x, x));
    const int quarter = static_cast<int>(quadrant & 3);
    const Q c = trig_series(x, square, true), s = trig_series(x, square, false);
    Q sin_val = (quarter & 1) ? c : s, cos_val = (quarter & 1) ? s : c;
    if ((quarter == 2 || quarter == 3) != negative)
        sin_val = neg(sin_val);
    if (quarter == 1 || quarter == 2)
        cos_val = neg(cos_val);
    return retain(f128_div(sin_val, cos_val));
}

/// Evaluate two raised to the input minus one for the x87 F2XM1 path.
SoftReal pow2m1(SoftReal input) {
    if (is_nan(input) || !input.value.signif)
        return input;
    plan();
    // Original exponent reduction passes [-0.5,0.5], within F2XM1's [-1,1].
    const Q x = f128_mul(wide(input), ln2);
    Q term = x, sum = x;
    for (int i = 2; i <= 30; ++i) {
        term = f128_mul(f128_mul(term, x), inv_fact[i]);
        sum = f128_add(sum, term);
    }
    return retain(sum);
}
} // namespace asitic::x87
