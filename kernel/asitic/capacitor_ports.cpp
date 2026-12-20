#include "extended_real.hpp"
#include "asitic/extended_unfolded.hpp"
#include "asitic/legacy_complex.hpp"

namespace asitic {
namespace {
/// Widen a stored binary64 value to extended precision.
AsiticReal load(const double& x) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = x;
#else
    asm("fldl %1" : "=t"(out) : "m"(x));
#endif
    return out;
}

/// Copy a complex cell without converting either component.
void copy(ComplexValue& dst, const ComplexValue& src) {
    __builtin_memcpy(&dst, &src, sizeof(dst));
}

/// Free the matrix storage unless the matrix borrows a vector buffer.
void destroy(const ComplexMatrix& m, SolverMemory memory) {
    if (!m.vector_reference)
        memory.put(m.data);
}

const AsiticReal two_pi = AsiticReal(0x1.921fb54442d18p+2L),
                 femto = AsiticReal(0x1.203af9ee75616p-50L);
} // namespace

/// Convert the symmetric capacitor matrix to port admittances in native terminal order.
void capacitor_port_admittance(const ComplexMatrix& cap, TwoPortAdmittance& ports) {
    ComplexValue a, b, d;
    copy(a, cap.data[0]);
    copy(b, cap.data[1]);
    copy(d, cap.data[3]);
    const AsiticReal br = load(b.real), bi = load(b.imag);
    ports.y22 = {x87::binary64(load(a.real) + br), x87::binary64(load(a.imag) + bi)};
    ports.y11 = {x87::binary64(load(d.real) + br), x87::binary64(load(d.imag) + bi)};
    ports.y21 = {x87::binary64(-br), x87::binary64(-bi)};
    copy(ports.y12, ports.y21);
}
} // namespace asitic
