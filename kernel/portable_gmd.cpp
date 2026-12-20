#include "portable_gmd.hpp"
extern "C" {
#include "platform.h"
#include "softfloat.h"
int sprintf(char*, const char*, ...);
}

namespace {
using Q = float128_t;
const Q ln2 = {{0xf35793c7673007e6ULL, 0x3ffe62e42fefa39eULL}};
const Q pi = {{0x8469898cc51701b8ULL, 0x4000921fb54442d1ULL}};

/// Widen a binary64 input to binary128.
Q from(double x) {
    union {
        double d;
        float64_t f;
    } v = {x};

    return f64_to_f128(v.f);
}

/// Round the binary128 result to binary64.
double to_double(Q x) {
    union {
        float64_t f;
        double d;
    } v = {f128_to_f64(x)};

    return v.d;
}

/// Convert a signed integer to binary128.
Q integer(int x) {
    return i32_to_f128(x);
}

/// Toggle the binary128 sign bit.
Q neg(Q x) {
    x.v[1] ^= 1ULL << 63;
    return x;
}

/// Clear the binary128 sign bit.
Q absq(Q x) {
    x.v[1] &= ~(1ULL << 63);
    return x;
}

/// Add two binary128 values.
Q add(Q a, Q b) {
    return f128_add(a, b);
}

/// Subtract the second binary128 value from the first.
Q sub(Q a, Q b) {
    return add(a, neg(b));
}

/// Multiply two binary128 values.
Q mul(Q a, Q b) {
    return f128_mul(a, b);
}

/// Divide the first binary128 value by the second.
Q divq(Q a, Q b) {
    return f128_div(a, b);
}

/// Recognize either sign of binary128 zero.
bool zero(Q x) {
    return !(x.v[0] | (x.v[1] & 0x7fffffffffffffffULL));
}

Q inverse_odd[48], inv_int[27], half_pi, quarter_pi, inv_24, inv_3, tan_pi8;
bool planned = false;

/// Initialize the range reduction constants and series coefficients once.
void plan() {
    if (planned)
        return;
    for (int i = 0; i < 48; ++i)
        inverse_odd[i] = divq(integer(1), integer(2 * i + 1));
    for (int i = 1; i <= 26; ++i)
        inv_int[i] = divq(integer(1), integer(i));
    half_pi = divq(pi, integer(2));
    quarter_pi = divq(pi, integer(4));
    inv_24 = divq(integer(1), integer(24));
    inv_3 = divq(integer(1), integer(3));
    tan_pi8 = from(.41421356237309503);
    planned = true;
}

/// Evaluate the natural logarithm after separating the binary exponent.
Q logarithm(Q x) {
    const int exponent = static_cast<int>((x.v[1] >> 48) & 0x7fff) - 16383;
    x.v[1] = (x.v[1] & 0x0000ffffffffffffULL) | 0x3fff000000000000ULL;
    const Q z = divq(sub(x, integer(1)), add(x, integer(1))), square = mul(z, z);
    plan();
    Q sum = inverse_odd[40];
    for (int i = 39; i >= 0; --i)
        sum = add(inverse_odd[i], mul(square, sum));
    return add(mul(integer(exponent), ln2), mul(integer(2), mul(z, sum)));
}

/// Evaluate arctangent for positive arguments up to one using angle reduction.
Q arctangent_unit(Q x) {
    // Caller passes 0 < x <= 1.
    plan();
    const bool shifted = f128_lt(tan_pi8, x);
    if (shifted)
        x = divq(sub(x, integer(1)), add(x, integer(1)));
    const Q square = neg(mul(x, x));
    Q sum = inverse_odd[47];
    for (int i = 46; i >= 0; --i)
        sum = add(inverse_odd[i], mul(square, sum));
    Q out = mul(x, sum);
    return shifted ? add(quarter_pi, out) : out;
}

/// Reduce the exponent by multiples of ln(2) before summing the series.
Q exponential(Q x) {
    plan();
    const Q scaled = divq(x, ln2);
    if (f128_lt(scaled, integer(-16380)))
        return integer(0);
    if (f128_lt(integer(16380), scaled))
        return Q{{0, 0x7fff000000000000ULL}};
    const Q nf = f128_roundToInt(scaled, softfloat_round_near_even, false);
    const int n = f128_to_i32(nf, softfloat_round_near_even, false);
    const Q r = sub(x, mul(nf, ln2));
    Q term = integer(1), sum = term;
    for (int i = 1; i <= 26; ++i) {
        term = mul(mul(term, r), inv_int[i]);
        sum = add(sum, term);
    }
    const int exp_field = static_cast<int>((sum.v[1] >> 48) & 0x7fff) + n;
    if (exp_field <= 0)
        return integer(0);
    if (exp_field >= 0x7fff)
        return Q{{0, 0x7fff000000000000ULL}};
    sum.v[1] =
        (sum.v[1] & 0x8000ffffffffffffULL) | (static_cast<unsigned long long>(exp_field) << 48);
    return sum;
}

struct PrimitiveEval {
    Q value, bound_contrib;
};

/// Evaluate the rectangular GMD antiderivative and its cancellation estimate.
PrimitiveEval primitive_eval(Q ax, Q ay) {
    // This mixed antiderivative satisfies G_xxyy = -log(x*x+y*y)-25/6 and is
    // symmetric under x -> -x, y -> -y, and (x,y) <-> (y,x). Keep all
    // cancelling terms wide: rounding each corner to double is ill-conditioned.
    plan();
    const Q x2 = mul(ax, ax), y2 = mul(ay, ay), x4 = mul(x2, x2), y4 = mul(y2, y2);
    Q logarithmic, angular = integer(0);
    if (!zero(ax) && !zero(ay)) {
        logarithmic = mul(
            mul(logarithm(add(x2, y2)), add(sub(x4, mul(integer(6), mul(x2, y2))), y4)), inv_24);
        // x*y*(x^2*atan(y/x) + y^2*atan(x/y)) = |x|*|y|*(x^2*atan(|y/x|) + y^2*atan(|x/y|)),
        // and atan(|y/x|) + atan(|x/y|) = pi/2, so only one arctangent on (0,1] is needed.
        Q atan_yx, atan_xy;
        if (f128_lt(ax, ay)) {
            atan_xy = arctangent_unit(divq(ax, ay));
            atan_yx = sub(half_pi, atan_xy);
        } else {
            atan_yx = arctangent_unit(divq(ay, ax));
            atan_xy = sub(half_pi, atan_yx);
        }
        angular = neg(mul(mul(mul(ax, ay), add(mul(x2, atan_yx), mul(y2, atan_xy))), inv_3));
    } else {
        const Q square = zero(ax) ? y2 : x2;
        logarithmic =
            zero(square) ? integer(0) : mul(mul(logarithm(square), mul(square, square)), inv_24);
    }
    // Include the polynomial scale even when log(x*x+y*y) is almost zero:
    // rounding 1+epsilon inside the logarithm can otherwise hide the error.
    const Q sum2 = add(x2, y2);
    return {add(logarithmic, angular), add(add(absq(logarithmic), absq(angular)), mul(sum2, sum2))};
}

/// Compare both words of the binary128 representations.
bool same_q(Q a, Q b) {
    return a.v[0] == b.v[0] && a.v[1] == b.v[1];
}

struct DD {
    double hi, lo;
};

/// Check host rounding assumptions before using compensated arithmetic.
inline bool host_is_round_nearest() {
    volatile double a = 1.0, b = 0x1.0p-55, c = -1.0;
    return (a + b == a) && (a - b == a) && (c + b == c) && (c - b == c);
}

/// Split a sum into its rounded value and exact residual.
inline DD two_sum(double a, double b) {
    const double s = a + b, v = s - a;
    return {s, (a - (s - v)) + (b - v)};
}

/// Recover the addition residual when the first operand dominates.
inline DD quick_two_sum(double a, double b) {
    const double s = a + b;
    return {s, b - (s - a)};
}

/// Split a product into its leading term and rounding residual.
inline DD two_prod(double a, double b) {
    const double p = a * b;
    constexpr double split = 134217729.0;
    const double ca = split * a, ah = ca - (ca - a), al = a - ah;
    const double cb = split * b, bh = cb - (cb - b), bl = b - bh;
    return {p, ((ah * bh - p) + ah * bl + al * bh) + al * bl};
}

/// Reverse the signs of both double-double terms.
inline DD dd_neg(DD a) {
    return {-a.hi, -a.lo};
}

/// Return the magnitude of a double-double value.
inline DD dd_abs(DD a) {
    return a.hi < 0.0 ? dd_neg(a) : a;
}

/// Add two double-double values.
inline DD dd_add(DD a, DD b) {
    const DD s = two_sum(a.hi, b.hi), t = two_sum(a.lo, b.lo), c = quick_two_sum(s.hi, s.lo + t.hi);
    return quick_two_sum(c.hi, c.lo + t.lo);
}

/// Subtract the second double-double value from the first.
inline DD dd_sub(DD a, DD b) {
    return dd_add(a, dd_neg(b));
}

/// Multiply two double-double values.
inline DD dd_mul(DD a, DD b) {
    const DD p = two_prod(a.hi, b.hi);
    return quick_two_sum(p.hi, p.lo + (a.hi * b.lo + a.lo * b.hi));
}

/// Divide the first double-double value by the second.
inline DD dd_div(DD a, DD b) {
    const double q1 = a.hi / b.hi;
    const DD r1 = dd_sub(a, dd_mul(b, {q1, 0.0}));
    const double q2 = r1.hi / b.hi;
    const DD r2 = dd_sub(r1, dd_mul(b, {q2, 0.0}));
    const double q3 = r2.hi / b.hi;
    return dd_add(quick_two_sum(q1, q2), {q3, 0.0});
}

/// Split a binary128 input into a leading double and residual.
inline DD dd_from_q(Q x) {
    const double hi = to_double(x), lo = to_double(sub(x, from(hi)));
    return quick_two_sum(hi, lo);
}

/// Extract the binary64 exponent field and subtract its bias.
inline int d_exp(double x) {
    union {
        double d;
        unsigned long long u;
    } v = {x};

    return static_cast<int>((v.u >> 52) & 0x7ff) - 1023;
}

/// Construct a normal binary64 power of two from its exponent.
inline double d_pow2(int n) {
    union {
        unsigned long long u;
        double d;
    } v = {static_cast<unsigned long long>(n + 1023) << 52};

    return v.d;
}

/// Scale both double-double terms by the same power of two.
inline DD dd_mul_pow2(DD a, int n) {
    const double p = d_pow2(n);
    return {a.hi * p, a.lo * p};
}

DD dd_ln2, dd_half_pi, dd_inv_24, dd_inv_3, dd_25_12;
DD dd_log_tbl[17], dd_atan_tbl[17], dd_exp2_tbl[16], dd_inv_odd[6], dd_inv_fact[9];
bool dd_planned = false;

/// Initialize double-double constants for the fast integral path.
void plan_dd() {
    if (dd_planned)
        return;
    plan();
    dd_ln2 = dd_from_q(ln2);
    dd_half_pi = dd_from_q(half_pi);
    dd_inv_24 = dd_from_q(inv_24);
    dd_inv_3 = dd_from_q(inv_3);
    dd_25_12 = dd_from_q(divq(integer(25), integer(12)));
    for (int k = 0; k <= 16; ++k) {
        dd_log_tbl[k] =
            k == 0 ? DD{0.0, 0.0} : dd_from_q(logarithm(divq(integer(16 + k), integer(16))));
        dd_atan_tbl[k] =
            k == 0 ? DD{0.0, 0.0} : dd_from_q(arctangent_unit(divq(integer(k), integer(16))));
    }
    for (int k = 0; k < 16; ++k)
        dd_exp2_tbl[k] =
            k == 0 ? DD{1.0, 0.0} : dd_from_q(exponential(divq(mul(integer(k), ln2), integer(16))));
    for (int i = 0; i < 6; ++i)
        dd_inv_odd[i] = dd_from_q(inverse_odd[i]);
    Q fact = integer(1);
    dd_inv_fact[0] = {1.0, 0.0};
    for (int i = 1; i <= 8; ++i) {
        fact = mul(fact, integer(i));
        dd_inv_fact[i] = dd_from_q(divq(integer(1), fact));
    }
    dd_planned = true;
}

/// Evaluate the reduced logarithm in double-double precision.
DD dd_log(DD x) {
    int e_bias = 0;
    if (x.hi < 0x1.0p-900) {
        x = dd_mul_pow2(x, 128);
        e_bias = -128;
    }
    const int e = d_exp(x.hi) + e_bias;
    const DD m = dd_mul_pow2(x, e_bias - e);
    int k = static_cast<int>((m.hi - 1.0) * 16.0 + 0.5);
    if (k < 0)
        k = 0;
    if (k > 16)
        k = 16;
    const double c = 1.0 + k * 0.0625;
    const DD z = dd_div(dd_sub(m, {c, 0.0}), dd_add(m, {c, 0.0}));
    const double zs = z.hi * z.hi;
    const double tail =
        ((((1.0 / 17.0) * zs + 1.0 / 15.0) * zs + 1.0 / 13.0) * zs + 1.0 / 11.0) * zs;
    const DD z2 = dd_mul(z, z);
    DD s = dd_add(dd_inv_odd[4], {tail, 0.0});
    for (int i = 3; i >= 0; --i)
        s = dd_add(dd_inv_odd[i], dd_mul(z2, s));
    const DD poly = dd_mul(dd_add(z, z), s);
    return dd_add(dd_add(dd_mul({static_cast<double>(e), 0.0}, dd_ln2), dd_log_tbl[k]), poly);
}

/// Evaluate arctangent on the unit interval in double-double precision.
DD dd_atan_unit(DD x) {
    int k = static_cast<int>(x.hi * 16.0 + 0.5);
    if (k < 0)
        k = 0;
    if (k > 16)
        k = 16;
    const double c = k * 0.0625;
    const DD z = dd_div(dd_sub(x, {c, 0.0}), dd_add({1.0, 0.0}, dd_mul({c, 0.0}, x)));
    const double nzs = -(z.hi * z.hi);
    const double tail =
        (((((1.0 / 21.0) * nzs + 1.0 / 19.0) * nzs + 1.0 / 17.0) * nzs + 1.0 / 15.0) * nzs +
         1.0 / 13.0) *
        nzs;
    const DD nz2 = dd_neg(dd_mul(z, z));
    DD s = dd_add(dd_inv_odd[5], {tail, 0.0});
    for (int i = 4; i >= 0; --i)
        s = dd_add(dd_inv_odd[i], dd_mul(nz2, s));
    return dd_add(dd_atan_tbl[k], dd_mul(z, s));
}

/// Evaluate the exponential in double-double precision.
DD dd_exp(DD x) {
    const double scaled = x.hi * (16.0 / 0.6931471805599453);
    const int m = static_cast<int>(scaled + (scaled >= 0.0 ? 0.5 : -0.5));
    const int n = m >= 0 ? (m / 16) : -((-m + 15) / 16);
    const int k = m - n * 16;
    const DD r = dd_sub(x, dd_mul({m * 0.0625, 0.0}, dd_ln2));
    const double rh = r.hi;
    double tail =
        (((((1.0 / 87178291200.0) * rh + 1.0 / 6227020800.0) * rh + 1.0 / 479001600.0) * rh +
          1.0 / 39916800.0) *
             rh +
         1.0 / 3628800.0) *
            rh +
        1.0 / 362880.0;
    tail *= rh;
    DD s = dd_add(dd_inv_fact[8], {tail, 0.0});
    for (int i = 7; i >= 0; --i)
        s = dd_add(dd_inv_fact[i], dd_mul(r, s));
    return dd_mul_pow2(dd_mul(s, dd_exp2_tbl[k]), n);
}

struct DDPrimitiveEval {
    DD value, bound_contrib;
};

/// Compute the rectangular integral primitive with compensated arithmetic.
DDPrimitiveEval primitive_dd(DD ax, DD ay) {
    const DD x2 = dd_mul(ax, ax), y2 = dd_mul(ay, ay), x4 = dd_mul(x2, x2), y4 = dd_mul(y2, y2);
    DD logarithmic{0.0, 0.0}, angular{0.0, 0.0};
    if (ax.hi != 0.0 && ay.hi != 0.0) {
        const DD poly = dd_add(dd_sub(x4, dd_mul({6.0, 0.0}, dd_mul(x2, y2))), y4);
        logarithmic = dd_mul(dd_mul(dd_log(dd_add(x2, y2)), poly), dd_inv_24);
        const DD atan_xy = dd_atan_unit(dd_div(ax, ay));
        const DD atan_yx = dd_sub(dd_half_pi, atan_xy);
        angular = dd_neg(dd_mul(
            dd_mul(dd_mul(ax, ay), dd_add(dd_mul(x2, atan_yx), dd_mul(y2, atan_xy))), dd_inv_3));
    } else {
        const DD sq = ax.hi == 0.0 ? y2 : x2;
        if (sq.hi != 0.0)
            logarithmic = dd_mul(dd_mul(dd_log(sq), dd_mul(sq, sq)), dd_inv_24);
    }
    const DD sum2 = dd_add(x2, y2);
    return {dd_add(logarithmic, angular),
            dd_add(dd_add(dd_abs(logarithmic), dd_abs(angular)), dd_mul(sum2, sum2))};
}

/// Compare the high and low terms of two double-double values.
bool same_dd(DD a, DD b) {
    return a.hi == b.hi && a.lo == b.lo;
}

/// Attempt the compensated GMD integral and reject unreliable cancellation.
bool gmd_fast_dd(double w1, double w2, double t1, double t2, double dx, double dy, double scale,
                 reasitic::GeometricMeanDistance& out) {
    if (scale < 1e-130 || scale > 1e130 || !host_is_round_nearest())
        return false;
    const DD r2 = dd_add(two_prod(dx, dx), two_prod(dy, dy));
    const DD ws = two_sum(w1, w2), ts = two_sum(t1, t2);
    const DD wlim = dd_mul({2.25, 0.0}, dd_mul(ws, ws)), tlim = dd_mul({2.25, 0.0}, dd_mul(ts, ts));
    const bool clearly_far =
        (r2.hi > wlim.hi * (1.0 + 0x1.0p-48)) && (r2.hi > tlim.hi * (1.0 + 0x1.0p-48));
    const bool clearly_near =
        (r2.hi < wlim.hi * (1.0 - 0x1.0p-48)) || (r2.hi < tlim.hi * (1.0 - 0x1.0p-48));
    if (clearly_far) {
        const double r0 = __builtin_sqrt(r2.hi);
        if (!(r0 >= 0x1.0p-900) || !__builtin_isfinite(r0))
            return false;
        const DD r = dd_mul({0.5, 0.0}, dd_add({r0, 0.0}, dd_div(r2, {r0, 0.0})));
        if (!(r.hi >= 0x1.0p-900) || !__builtin_isfinite(r.hi))
            return false;
        const double err = r.hi * 0x1.0p-96;
        if (!(err > 0.0))
            return false;
        const double low = dd_sub(r, {err, 0.0}).hi, high = dd_add(r, {err, 0.0}).hi;
        if (low == high && __builtin_isfinite(low) && low >= 0.0) {
            out = {low, 0, true, 106};
            return true;
        }
        return false;
    }
    if (!clearly_near)
        return false;
    plan_dd();
    const DD s{scale, 0.0};
    const DD a = dd_div({w1, 0.0}, s), b = dd_div({w2, 0.0}, s), c = dd_div({t1, 0.0}, s),
             d = dd_div({t2, 0.0}, s);
    const DD x = dd_div({dx, 0.0}, s), y = dd_div({dy, 0.0}, s);
    const DD volume = dd_mul(dd_mul(a, b), dd_mul(c, d));
    if (!(volume.hi >= 1e-40))
        return false;
    const DD ws_n = dd_add(a, b), wd_n = dd_sub(a, b), ts_n = dd_add(c, d), td_n = dd_sub(c, d);
    const DD half{0.5, 0.0};
    const DD xs[] = {
        dd_abs(dd_sub(dd_mul(wd_n, half), x)), dd_abs(dd_sub(dd_neg(dd_mul(ws_n, half)), x)),
        dd_abs(dd_sub(dd_mul(ws_n, half), x)), dd_abs(dd_sub(dd_neg(dd_mul(wd_n, half)), x))};
    const DD ys[] = {dd_abs(dd_sub(dd_mul(td_n, half), y)), dd_abs(dd_sub(dd_mul(ts_n, half), y)),
                     dd_abs(dd_sub(dd_neg(dd_mul(ts_n, half)), y)),
                     dd_abs(dd_sub(dd_neg(dd_mul(td_n, half)), y))};
    DD rows[4], magnitude{0.0, 0.0};
    const int signs[] = {1, -1, -1, 1};
    DD seen_x[16], seen_y[16];
    DDPrimitiveEval seen_eval[16];
    int seen_count = 0;
    for (int i = 0; i < 4; ++i) {
        DD terms[4];
        for (int j = 0; j < 4; ++j) {
            DD ax = xs[i], ay = ys[j];
            if (ay.hi < ax.hi || (ay.hi == ax.hi && ay.lo < ax.lo)) {
                const DD tmp = ax;
                ax = ay;
                ay = tmp;
            }
            int hit = -1;
            for (int k = 0; k < seen_count; ++k)
                if (same_dd(seen_x[k], ax) && same_dd(seen_y[k], ay)) {
                    hit = k;
                    break;
                }
            DDPrimitiveEval ev;
            if (hit >= 0)
                ev = seen_eval[hit];
            else {
                ev = primitive_dd(ax, ay);
                seen_x[seen_count] = ax;
                seen_y[seen_count] = ay;
                seen_eval[seen_count] = ev;
                ++seen_count;
            }
            magnitude = dd_add(magnitude, ev.bound_contrib);
            terms[j] = signs[j] < 0 ? dd_neg(ev.value) : ev.value;
        }
        rows[i] = dd_add(dd_add(terms[0], terms[1]), dd_add(terms[2], terms[3]));
        if (signs[i] < 0)
            rows[i] = dd_neg(rows[i]);
    }
    if (!(magnitude.hi > 0.0) || !__builtin_isfinite(magnitude.hi))
        return false;
    const int loss = d_exp(magnitude.hi) - d_exp(volume.hi);
    if (loss > 30)
        return false;
    const DD total = dd_add(dd_add(rows[0], rows[1]), dd_add(rows[2], rows[3]));
    const DD average = dd_sub(dd_div(dd_neg(dd_mul(total, half)), volume), dd_25_12);
    if (!(average.hi > -650.0 && average.hi < 650.0))
        return false;
    const DD value = dd_mul(s, dd_exp(average));
    if (!(value.hi >= 0x1.0p-900) || !__builtin_isfinite(value.hi))
        return false;
    const double err = value.hi * d_pow2(loss - 84);
    if (!(err > 0.0) || !__builtin_isfinite(err))
        return false;
    const double low = dd_sub(value, {err, 0.0}).hi, high = dd_add(value, {err, 0.0}).hi;
    if (low != high || !__builtin_isfinite(low) || low < 0.0)
        return false;
    out = {low, loss, true, 106};
    return true;
}

/// Compare binary128 operands with a margin for rounding uncertainty.
int compare_guarded(Q a, Q b) {
    const Q margin = {{0, static_cast<unsigned long long>(16383 - 108) << 48}},
            difference = sub(a, b), error = mul(add(absq(a), absq(b)), margin);
    return f128_lt(error, difference) ? 1 : f128_lt(difference, neg(error)) ? -1 : 0;
}

/// Extract the binary128 exponent field and subtract its bias.
int exponent(Q x) {
    return static_cast<int>((x.v[1] >> 48) & 0x7fff) - 16383;
}
} // namespace

namespace reasitic {
/// Evaluate the nonnegative QUADPACK error ratio raised to the three-halves power.
double error_power_stable(double x) {
    // QUADPACK needs x^(3/2) for a nonnegative error ratio. This form avoids
    // a processor-dependent logarithm/exponential pair and its underflow stages.
    if (__builtin_isnan(x) || x < 0)
        return __builtin_nan("");
    if (x == 0)
        return 0.;
    if (__builtin_isinf(x))
        return x;
    const unsigned saved = softfloat_roundingMode;
    softfloat_roundingMode = softfloat_round_near_even;
    const Q input = from(x), value = mul(input, f128_sqrt(input)),
            margin = {{0, static_cast<unsigned long long>(16383 - 108) << 48}},
            error = mul(absq(value), margin);
    const double lower = to_double(sub(value, error)), upper = to_double(add(value, error));
    softfloat_roundingMode = saved;
    return lower == upper ? lower : error_power_big(x);
}

/// Compute the geometric mean distance between two rectangular cross sections.
/// The result includes the working precision, cancellation estimate and reliability flag.
GeometricMeanDistance geometric_mean_distance(double w1, double w2, double t1, double t2, double dx,
                                              double dy) {
    const unsigned saved = softfloat_roundingMode;
    softfloat_roundingMode = softfloat_round_near_even;

    struct Restore {
        unsigned mode;

        ~Restore() {
            softfloat_roundingMode = mode;
        }
    } restore{saved};

    const double inputs[] = {w1, w2, t1, t2, dx, dy};
    double scale = 0;
    for (int i = 0; i < 6; ++i) {
        if (!__builtin_isfinite(inputs[i]) || (i < 4 && inputs[i] <= 0))
            return {__builtin_nan(""), 0, false, 128};
        const double magnitude = inputs[i] < 0 ? -inputs[i] : inputs[i];
        if (magnitude > scale)
            scale = magnitude;
    }
    GeometricMeanDistance fast_result;
    if (gmd_fast_dd(w1, w2, t1, t2, dx, dy, scale, fast_result))
        return fast_result;
    const Q rawx = from(dx), rawy = from(dy), radial_square = add(mul(rawx, rawx), mul(rawy, rawy)),
            raw_width = add(from(w1), from(w2)), raw_thickness = add(from(t1), from(t2));
    const int width_test =
                  compare_guarded(radial_square, mul(from(2.25), mul(raw_width, raw_width))),
              thickness_test = compare_guarded(radial_square,
                                               mul(from(2.25), mul(raw_thickness, raw_thickness)));
    // Preserve the model's far-field approximation. Decide a borderline cutoff
    // with exact dyadic arithmetic rather than a rounded radius or width sum.
    const bool farfield = width_test < 0 || thickness_test < 0 ? false
                          : width_test > 0 && thickness_test > 0
                              ? true
                              : gmd_farfield_exact(w1, w2, t1, t2, dx, dy);
    if (farfield) {
        const Q radius = f128_sqrt(radial_square),
                margin = {{0, static_cast<unsigned long long>(16383 - 108) << 48}},
                error = mul(absq(radius), margin);
        const double lower = to_double(sub(radius, error)), upper = to_double(add(radius, error));
        const double result = lower == upper ? lower : geometry_radius_big(dx, dy);
        return {result, 0, static_cast<bool>(__builtin_isfinite(result)), 128};
    }
    const Q s = from(scale), a = divq(from(w1), s), b = divq(from(w2), s), c = divq(from(t1), s),
            d = divq(from(t2), s), x = divq(from(dx), s), y = divq(from(dy), s), ws = add(a, b),
            ts = add(c, d);
    const Q half = from(.5), wd = sub(a, b), td = sub(c, d);
    const Q xs[] = {absq(sub(mul(wd, half), x)), absq(sub(neg(mul(ws, half)), x)),
                    absq(sub(mul(ws, half), x)), absq(sub(neg(mul(wd, half)), x))};
    const Q ys[] = {absq(sub(mul(td, half), y)), absq(sub(mul(ts, half), y)),
                    absq(sub(neg(mul(ts, half)), y)), absq(sub(neg(mul(td, half)), y))};
    Q rows[4], magnitude = integer(0);
    const int signs[] = {1, -1, -1, 1};
    Q seen_x[16], seen_y[16];
    PrimitiveEval seen_eval[16];
    int seen_count = 0;
    for (int i = 0; i < 4; ++i) {
        Q terms[4];
        for (int j = 0; j < 4; ++j) {
            Q ax = xs[i], ay = ys[j];
            if (f128_lt(ay, ax)) {
                const Q tmp = ax;
                ax = ay;
                ay = tmp;
            }
            int hit = -1;
            for (int k = 0; k < seen_count; ++k)
                if (same_q(seen_x[k], ax) && same_q(seen_y[k], ay)) {
                    hit = k;
                    break;
                }
            PrimitiveEval ev;
            if (hit >= 0)
                ev = seen_eval[hit];
            else {
                ev = primitive_eval(ax, ay);
                seen_x[seen_count] = ax;
                seen_y[seen_count] = ay;
                seen_eval[seen_count] = ev;
                ++seen_count;
            }
            magnitude = add(magnitude, ev.bound_contrib);
            terms[j] = signs[j] < 0 ? neg(ev.value) : ev.value;
        }
        rows[i] = add(add(terms[0], terms[1]), add(terms[2], terms[3]));
        if (signs[i] < 0)
            rows[i] = neg(rows[i]);
    }
    const Q total = add(add(rows[0], rows[1]), add(rows[2], rows[3])),
            volume = mul(mul(a, b), mul(c, d));
    const int loss = exponent(magnitude) - exponent(volume);
    // 113 significand bits, with 53 result bits and a conservative guard margin.
    if (loss > 40)
        return geometric_mean_distance_big(w1, w2, t1, t2, dx, dy);
    const Q average = sub(divq(neg(mul(total, half)), volume), divq(integer(25), integer(12)));
    const Q value = mul(s, exponential(average));
    // Bound roundoff growth by the size of the primitive terms relative to
    // the integration volume; fall back when the final double is ambiguous.
    Q relative = {{0, static_cast<unsigned long long>(16383 + loss - 96) << 48}};
    const Q error = mul(absq(value), relative);
    const double lower = to_double(sub(value, error)), upper = to_double(add(value, error));
    if (lower != upper)
        return geometric_mean_distance_big(w1, w2, t1, t2, dx, dy);
    return {lower, loss, __builtin_isfinite(lower) && lower >= 0, 128};
}
} // namespace reasitic

/// Return distance and precision diagnostics for two rectangular cross sections.
extern "C" const char* probe_gmd(double w1, double w2, double t1, double t2, double dx, double dy) {
    static char output[512];
    const auto r = reasitic::geometric_mean_distance(w1, w2, t1, t2, dx, dy);
    if (!r.reliable)
        sprintf(output,
                "{\"error\":\"Invalid or unrepresentable cross-section "
                "distance\",\"cancellation_bits\":%d,\"precision_bits\":%d}",
                r.cancellation_bits, r.precision_bits);
    else
        sprintf(output, "{\"distance\":%.17g,\"cancellation_bits\":%d,\"precision_bits\":%d}",
                r.distance, r.cancellation_bits, r.precision_bits);
    return output;
}

/// Report the rounded quadrature error power for one input.
extern "C" const char* probe_error_power(double x) {
    static char output[256];
    const double y = reasitic::error_power_stable(x);
    if (!__builtin_isfinite(y))
        return "{\"error\":\"Nonfinite power result\"}";
    sprintf(output, "{\"value\":%.17g}", y);
    return output;
}
