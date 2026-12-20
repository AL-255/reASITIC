#include "extended_real.hpp"
#include "asitic/lapack.hpp"

namespace asitic::lapack {
/// Trap on a fatal solver error when no host handler is linked.
[[noreturn]] __attribute__((weak)) void fatal_error(const char*) {
    __builtin_trap();
}

/// Delegate an unrecoverable application error to the solver fatal handler.
[[noreturn]] __attribute__((weak)) void application_fatal_error(const char* message) {
    fatal_error(message);
}

/// Provide a no-op default for reporting invalid numerical routine arguments.
__attribute__((weak)) void argument_error(const char*, int) {}

namespace {
using x87::binary64;

/// Round the extended value directly into the destination double.
void store_binary64(double& destination, AsiticReal value) {
    // The native final FSTP does not reload subnormal results. Returning a
    // rounded double through a C++ temporary would add an FLD and set DE.
#ifdef __EMSCRIPTEN__
    destination = x87::binary64(value);
#else
    asm volatile("fstpl %0" : "=m"(destination) : "t"(value) : "st");
#endif
}

/// Multiply complex values and round each component after accumulation.
ComplexValue product(const ComplexValue& a, const ComplexValue& b) {
    return {binary64((AsiticReal)a.real * b.real - (AsiticReal)a.imag * b.imag),
            binary64((AsiticReal)a.imag * b.real + (AsiticReal)a.real * b.imag)};
}
} // namespace

/// Sum the absolute component values for complex pivot comparisons.
AsiticReal abs1(const ComplexValue& z) {
    return x87::abs(z.real) + x87::abs(z.imag);
}

/// Compute the Euclidean magnitude by scaling with the larger component.
AsiticReal magnitude(const ComplexValue& z) {
    AsiticReal x = z.real, y = z.imag;
    if (x < 0)
        x = -x;
    if (y < 0)
        y = -y;
    if (x < y) {
        const AsiticReal t = x;
        x = y;
        y = t;
    }
    if (x + y == x)
        return x;
    const AsiticReal r = y / x;
    return x87::sqrt(AsiticReal(1.0L) + r * r) * x;
}

/// Divide complex numbers using a ratio of denominator components to limit overflow.
void divide(ComplexValue& out, const ComplexValue& a, const ComplexValue& b) {
    const AsiticReal c = b.real, d = b.imag;
    const AsiticReal ac = c < 0 ? -c : c, ad = d < 0 ? -d : d;
    AsiticReal real, imag;
    if (ac <= ad) {
        if (ad == 0)
            fatal_error("complex division by zero");
        const AsiticReal r = c / d, denom = r * r * d + d;
        real = ((AsiticReal)a.real * r + a.imag) / denom;
        imag = ((AsiticReal)a.imag * r - a.real) / denom;
    } else {
        const AsiticReal r = d / c, denom = r * r * c + c;
        real = ((AsiticReal)a.imag * r + a.real) / denom;
        imag = ((AsiticReal)a.imag - (AsiticReal)a.real * r) / denom;
    }
    store_binary64(out.imag, imag);
    store_binary64(out.real, real);
}

/// Evaluate the complex square root from the magnitude and component signs.
void square_root(ComplexValue& out, const ComplexValue& z) {
    const AsiticReal real = z.real, imag = z.imag, m = magnitude(z);
    if (m == 0) {
        out = {0, 0};
        return;
    }
    // The native test selects the first branch only for ordered real > 0.
    // A NaN real part takes this branch, including the imaginary sign change.
    if (!(real > 0)) {
        const AsiticReal t = x87::sqrt(AsiticReal(0.5L) * (m - real));
        const double im = binary64(imag < 0 ? -t : t);
        out.imag = im;
        store_binary64(out.real, (imag / im) / AsiticReal(2.0L));
    } else {
        const AsiticReal t = x87::sqrt(AsiticReal(0.5L) * (real + m));
        store_binary64(out.real, t);
        store_binary64(out.imag, (imag / t) / AsiticReal(2.0L));
    }
}

/// Raise a complex value to a signed integer power by repeated squaring.
void integer_power(ComplexValue& out, const ComplexValue& z, int exponent) {
    ComplexValue acc{1, 0}, base = z;
    unsigned p = static_cast<unsigned>(exponent);
    if (exponent < 0) {
        p = 0u - p;
        divide(base, acc, z);
    }
    while (p) {
        if (p & 1)
            acc = product(acc, base);
        p >>= 1;
        if (!p)
            break;
        const AsiticReal real =
            (AsiticReal)base.real * base.real - (AsiticReal)base.imag * base.imag;
        const AsiticReal imag = ((AsiticReal)base.real + base.real) * base.imag;
        base.imag = binary64(imag);
        base.real = binary64(real);
    }
    out = acc;
}

/// Compute eigenvalues and rotation factors for a complex symmetric 2×2 block.
void eigen2(const ComplexValue& a, const ComplexValue& b, const ComplexValue& c, ComplexValue& rt1,
            ComplexValue& rt2, ComplexValue& evscal, ComplexValue& cs1, ComplexValue& sn1) {
    if (magnitude(b) == 0) {
        rt1 = a;
        rt2 = c;
        const double m = binary64(magnitude(rt1));
        if (magnitude(rt2) <= m) {
            cs1 = {1, 0};
            sn1 = {0, 0};
        } else {
            const auto t = rt1;
            rt1 = rt2;
            rt2 = t;
            cs1 = {0, 0};
            sn1 = {1, 0};
        }
        return;
    }
    const ComplexValue s{binary64(((AsiticReal)a.real + c.real) * AsiticReal(0.5L)),
                         binary64(((AsiticReal)a.imag + c.imag) * AsiticReal(0.5L))};
    const ComplexValue diff{binary64((AsiticReal)a.real - c.real),
                            binary64((AsiticReal)a.imag - c.imag)};
    ComplexValue t{binary64((AsiticReal)diff.real * AsiticReal(0.5L)),
                   binary64((AsiticReal)diff.imag * AsiticReal(0.5L))};
    const double bn = binary64(magnitude(b));
    AsiticReal z = magnitude(t);
    if (z <= bn)
        z = bn;
    const double zd = binary64(z);
    if (z > 0) {
        ComplexValue st{binary64(t.real / z), binary64(t.imag / z)},
            sb{binary64((AsiticReal)b.real / zd), binary64((AsiticReal)b.imag / zd)};
        ComplexValue t2, b2, root;
        integer_power(t2, st, 2);
        integer_power(b2, sb, 2);
        const ComplexValue sum{binary64((AsiticReal)t2.real + b2.real),
                               binary64((AsiticReal)t2.imag + b2.imag)};
        square_root(root, sum);
        t = {binary64((AsiticReal)zd * root.real), binary64((AsiticReal)zd * root.imag)};
    }
    rt1 = {binary64((AsiticReal)s.real + t.real), binary64((AsiticReal)s.imag + t.imag)};
    rt2 = {binary64((AsiticReal)s.real - t.real), binary64((AsiticReal)s.imag - t.imag)};
    const double m1 = binary64(magnitude(rt1));
    if (m1 < magnitude(rt2)) {
        const auto tmp = rt1;
        rt1 = rt2;
        rt2 = tmp;
    }
    const ComplexValue delta{binary64((AsiticReal)rt1.real - a.real),
                             binary64((AsiticReal)rt1.imag - a.imag)};
    divide(sn1, delta, b);
    const AsiticReal n = magnitude(sn1);
    const double nd = binary64(n);
    if (n > AsiticReal(1.0L)) {
        const ComplexValue scaled{binary64(sn1.real / n), binary64(sn1.imag / n)};
        ComplexValue sq, root;
        integer_power(sq, scaled, 2);
        const AsiticReal inv = AsiticReal(1.0L) / n;
        const ComplexValue sum{binary64(inv * inv + sq.real), sq.imag};
        square_root(root, sum);
        t = {binary64((AsiticReal)nd * root.real), binary64((AsiticReal)nd * root.imag)};
    } else {
        const AsiticReal re = (AsiticReal)sn1.real * sn1.real - (AsiticReal)sn1.imag * sn1.imag;
        const double im =
            binary64((AsiticReal)sn1.real * sn1.imag + (AsiticReal)sn1.real * sn1.imag);
        const ComplexValue sum{binary64(re + AsiticReal(1.0L)),
                               binary64((AsiticReal)im + AsiticReal(0.0L))};
        square_root(t, sum);
    }
    if (magnitude(t) >= AsiticReal(0x1.999999999999ap-4L)) {
        const ComplexValue one{1, 0};
        divide(evscal, one, t);
        cs1 = evscal;
        sn1 = product(sn1, evscal);
    } else
        evscal = {0, 0};
}
} // namespace asitic::lapack
