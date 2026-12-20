#include "extended_real.hpp"
#include "asitic/network.hpp"
#include "asitic/legacy_complex.hpp"

namespace asitic {
namespace {
using x87::binary64;

struct ExtendedComplex {
    AsiticReal real, imag;
};

/// Multiply complex admittance entries without rounding the intermediate components.
ExtendedComplex multiply(const ComplexValue& a, const ComplexValue& b) {
    return {(AsiticReal)a.real * b.real - (AsiticReal)a.imag * b.imag,
            (AsiticReal)a.imag * b.real + (AsiticReal)a.real * b.imag};
}

/// Derive the differential input impedance from the two-port admittance.
ComplexValue differential_impedance(const TwoPortAdmittance& y) {
    const auto product = multiply(y.y22, y.y11);
    const AsiticReal squared_real =
        (AsiticReal)y.y21.real * y.y21.real - (AsiticReal)y.y21.imag * y.y21.imag;
    const double square64 = binary64(squared_real);
    const AsiticReal square_product = (AsiticReal)y.y21.real * y.y21.imag,
                     squared_imag = square_product + square_product;
    const ComplexValue determinant{binary64(product.real - square64),
                                   binary64(product.imag - squared_imag)};
    const ComplexValue numerator{
        binary64(((AsiticReal)y.y22.real + y.y11.real) + ((AsiticReal)y.y21.real + y.y21.real)),
        binary64(((AsiticReal)y.y22.imag + y.y11.imag) + ((AsiticReal)y.y21.imag + y.y21.imag))};
    return legacy::divide(numerator, determinant);
}

// Native804e9b0 explicitly quiets these loads. Its last cross-product
// operand is instead an FMUL memory operand: loading it separately can raise
// a denormal exception even when the native NaN operation suppresses it.
/// Reproduce the discarded binary64 store while leaving the live value extended.
void terminated_discard(AsiticReal value) {
    double slot;
#ifdef __EMSCRIPTEN__
    slot = x87::binary64(value);
#else
    asm volatile("fstl %0" : "=m"(slot) : "t"(value));
#endif
}

/// Load a terminated-network operand from binary64 storage.
AsiticReal terminated_load(const double& x) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = x;
#else
    asm volatile("fldl %1" : "=t"(out) : "m"(x));
#endif
    return out;
}

/// Multiply an extended value by a binary64 memory operand.
AsiticReal terminated_multiply_memory(AsiticReal x, const double& y) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = x * y;
#else
    asm volatile("fmull %2" : "=t"(out) : "0"(x), "m"(y));
#endif
    return out;
}

/// Compute the diagonal admittance product for the loaded determinant.
ExtendedComplex terminated_base(const ComplexValue& a, const ComplexValue& b) {
    const AsiticReal ar = terminated_load(a.real), br = terminated_load(b.real), first = ar * br,
                     ai = terminated_load(a.imag), bi = terminated_load(b.imag);
    return {first - ai * bi, ar * bi + ai * br};
}

/// Compute the contribution of the load admittance to the determinant.
ExtendedComplex terminated_extra(const ComplexValue& a, const ComplexValue& b) {
    const AsiticReal ar = terminated_load(a.real), ai = terminated_load(a.imag);
    return {terminated_multiply_memory(ar, b.real) - terminated_multiply_memory(ai, b.imag),
            terminated_multiply_memory(ar, b.imag) + terminated_multiply_memory(ai, b.real)};
}

/// Multiply the off-diagonal entries in the original operand order.
ExtendedComplex terminated_cross(const ComplexValue& c, const ComplexValue& d) {
    const AsiticReal cr = terminated_load(c.real), dr = terminated_load(d.real), first = cr * dr,
                     ci = terminated_load(c.imag);
    return {first - terminated_multiply_memory(ci, d.imag),
            dr * ci + terminated_multiply_memory(cr, d.imag)};
}

/// Square a power ratio and round it to binary64, preserving a zero result.
double power_square(AsiticReal x) {
    return x == 0 ? 0 : binary64((x * x) * AsiticReal(1.0L));
}
} // namespace

/// Return the selected port impedance or the differential impedance.
ComplexValue two_port_impedance(const TwoPortAdmittance& y, bool differential, int port) {
    return differential ? differential_impedance(y) : legacy::divide(1., port == 1 ? y.y22 : y.y11);
}

/// Return the reactive component used by the resonance search.
AsiticReal two_port_imaginary_impedance(const TwoPortAdmittance& y, int differential) {
    return differential ? differential_impedance(y).imag : legacy::divide(1., y.y22).imag;
}

/// Calculate input impedance at one port with a complex load on the other.
ComplexValue terminated_two_port_impedance(const TwoPortAdmittance& y, const ComplexValue& load,
                                           int port) {
    const auto admittance = legacy::divide(1., load);
    const auto base = terminated_base(y.y22, y.y11);
    const auto extra = terminated_extra(port == 1 ? y.y22 : y.y11, admittance);
    // Discarded native FST copies raise overflow/underflow/inexact flags while
    // the live base, extra and combined values retain extended precision.
    terminated_discard(base.real);
    terminated_discard(base.imag);
    terminated_discard(extra.real);
    terminated_discard(extra.imag);
    const AsiticReal total_real = base.real + extra.real, total_imag = base.imag + extra.imag;
    terminated_discard(total_real);
    terminated_discard(total_imag);
    const auto cross = terminated_cross(y.y21, y.y12);
    terminated_discard(cross.real);
    terminated_discard(cross.imag);
    const ComplexValue& other = port == 1 ? y.y11 : y.y22;
    const ComplexValue numerator{binary64(terminated_load(other.real) + admittance.real),
                                 binary64(terminated_load(other.imag) + admittance.imag)},
        denominator{binary64(total_real - cross.real), binary64(total_imag - cross.imag)};
    return legacy::divide(numerator, denominator);
}

/// Combine series and shunt losses into an equivalent parallel resistance.
AsiticReal pi_shunt_resistance(const PiEquivalent& p, int differential) {
    const AsiticReal two_pi = AsiticReal(0x1.921fb54442d18p+2L);
    const AsiticReal capacitance =
                         differential ? ((AsiticReal)p.capacitance_second * p.capacitance_first) /
                                            ((AsiticReal)p.capacitance_second + p.capacitance_first)
                                      : p.capacitance_second,
                     resistance = differential
                                      ? (AsiticReal)p.resistance_second + p.resistance_first
                                      : p.resistance_second,
                     angular = (AsiticReal)p.frequency * two_pi;
    const double a = power_square((angular * p.inductance) / p.resistance),
                 b = power_square(AsiticReal(1.0L) / ((angular * capacitance) * resistance));
    const AsiticReal series = ((AsiticReal)a + AsiticReal(1.0L)) * p.resistance,
                     shunt = (AsiticReal(1.0L) + b) * resistance;
    return (series * shunt) / (series + shunt);
}

/// Estimate the pi network resonance in hertz with a loss correction.
AsiticReal pi_resonant_frequency(const PiEquivalent& p) {
    const AsiticReal ratio = (AsiticReal)p.capacitance_second / p.inductance,
                     correction =
                         (AsiticReal(1.0L) - ((AsiticReal)p.resistance * p.resistance) * ratio) /
                         (AsiticReal(1.0L) -
                          ((AsiticReal)p.resistance_second * p.resistance_second) * ratio);
    AsiticReal result = AsiticReal(1.0L) / ((AsiticReal)p.inductance * p.capacitance_second);
    if (correction > 0)
        result *= correction;
    return x87::sqrt(result) / AsiticReal(0x1.921fb54442d18p+2L);
}

/// Recover the pi model from the two-port row sums and transfer admittance.
PiEquivalent extract_pi_equivalent(const TwoPortAdmittance& y, double frequency) {
    const ComplexValue second{binary64((AsiticReal)y.y21.real + y.y22.real),
                              binary64((AsiticReal)y.y21.imag + y.y22.imag)},
        first{binary64((AsiticReal)y.y11.real + y.y12.real),
              binary64((AsiticReal)y.y11.imag + y.y12.imag)},
        series{-y.y21.real, -y.y21.imag};
    const double angular = binary64((AsiticReal)frequency * AsiticReal(0x1.921fb54442d18p+2L));
    const auto impedance = legacy::divide(1., series);
    PiEquivalent result{};
    result.frequency = frequency;
    result.resistance = impedance.real;
    result.inductance = binary64((AsiticReal)impedance.imag / angular);
    if (binary64(x87::sqrt((AsiticReal)second.real * second.real +
                           (AsiticReal)second.imag * second.imag)) > 0x1.b7cdfd9d7bdbbp-34) {
        const auto z = legacy::divide(1., second);
        result.resistance_second = z.real;
        result.capacitance_second = binary64(-AsiticReal(1.0L) / ((AsiticReal)angular * z.imag));
    } else {
        result.resistance_second = 1e15;
        result.capacitance_second = 0;
    }
    if (binary64(x87::sqrt((AsiticReal)first.real * first.real +
                           (AsiticReal)first.imag * first.imag)) > 0x1.b7cdfd9d7bdbbp-34) {
        const auto z = legacy::divide(1., first);
        result.resistance_first = z.real;
        result.capacitance_first = binary64(-AsiticReal(1.0L) / ((AsiticReal)angular * z.imag));
    } else {
        result.resistance_first = 1e15;
        result.capacitance_first = 0;
    }
    result.quality_first = binary64(-((AsiticReal)second.imag + series.imag) /
                                    ((AsiticReal)second.real + series.real));
    result.quality_second =
        binary64(-((AsiticReal)series.imag + first.imag) / ((AsiticReal)series.real + first.real));
    const auto differential = two_port_impedance(y, true, 1);
    result.quality_differential = binary64((AsiticReal)differential.imag / differential.real);
    result.shunt_single = binary64(pi_shunt_resistance(result, 0));
    result.shunt_differential = binary64(pi_shunt_resistance(result, 1));
    return result;
}
#ifdef __EMSCRIPTEN__

/// Extract the pi model using independently computed shunt admittances.
PiEquivalent extract_pi_equivalent_with_shunts(const TwoPortAdmittance& y, double frequency,
                                               ComplexValue first, ComplexValue second) {
    const ComplexValue series{-y.y21.real, -y.y21.imag};
    const double angular = binary64((AsiticReal)frequency * AsiticReal(0x1.921fb54442d18p+2L));
    const auto impedance = legacy::divide(1., series);
    PiEquivalent result{};
    result.frequency = frequency;
    result.resistance = impedance.real;
    result.inductance = binary64((AsiticReal)impedance.imag / angular);
    if (binary64(x87::sqrt((AsiticReal)second.real * second.real +
                           (AsiticReal)second.imag * second.imag)) > 0x1.b7cdfd9d7bdbbp-34) {
        const auto z = legacy::divide(1., second);
        result.resistance_second = z.real;
        result.capacitance_second = binary64(-AsiticReal(1.0L) / ((AsiticReal)angular * z.imag));
    } else {
        result.resistance_second = 1e15;
        result.capacitance_second = 0;
    }
    if (binary64(x87::sqrt((AsiticReal)first.real * first.real +
                           (AsiticReal)first.imag * first.imag)) > 0x1.b7cdfd9d7bdbbp-34) {
        const auto z = legacy::divide(1., first);
        result.resistance_first = z.real;
        result.capacitance_first = binary64(-AsiticReal(1.0L) / ((AsiticReal)angular * z.imag));
    } else {
        result.resistance_first = 1e15;
        result.capacitance_first = 0;
    }
    result.quality_first = binary64(-((AsiticReal)second.imag + series.imag) /
                                    ((AsiticReal)second.real + series.real));
    result.quality_second =
        binary64(-((AsiticReal)series.imag + first.imag) / ((AsiticReal)series.real + first.real));
    const auto differential = two_port_impedance(y, true, 1);
    result.quality_differential = binary64((AsiticReal)differential.imag / differential.real);
    result.shunt_single = binary64(pi_shunt_resistance(result, 0));
    result.shunt_differential = binary64(pi_shunt_resistance(result, 1));
    return result;
}
#endif
} // namespace asitic
